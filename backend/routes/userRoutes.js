const express = require('express');
const { protect } = require('../middleware/auth');
const { aiLimiter } = require('../middleware/rateLimit');
const upload = require('../middleware/upload');
const User = require('../models/User');
const aiService = require('../services/aiService');
// pdfService (pdfjs) is required lazily in the upload handler — see jobRoutes.
const fs = require('fs');

const { normalizeEmail, isValidEmail } = require('../utils/validate');

function hasPdfSignature(filePath) {
    let fd;
    try {
        fd = fs.openSync(filePath, 'r');
        const buf = Buffer.alloc(5);
        fs.readSync(fd, buf, 0, 5, 0);
        return buf.toString('latin1') === '%PDF-';
    } catch {
        return false;
    } finally {
        if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
    }
}

const r = express.Router();

// ─── Update Profile (manual entry) ──────────────────────────
r.put('/profile', protect, async (req, res) => {
    try {
        // Only allow updating safe fields
        const allowedFields = ['name', 'email', 'phone', 'skills', 'experience', 'projects', 'education', 'certifications', 'summary', 'github', 'linkedin', 'portfolio', 'location', 'openToRemote', 'openToRelocate'];
        const updates = {};
        for (const field of allowedFields) {
            if (req.body[field] !== undefined) {
                updates[field] = field === 'email' ? normalizeEmail(req.body[field]) : req.body[field];
            }
        }

        if (updates.email !== undefined) {
            if (!isValidEmail(updates.email)) {
                return res.status(400).json({ success: false, message: 'Invalid email' });
            }
            const existing = await User.findOne({ email: updates.email, _id: { $ne: req.user._id } });
            if (existing) {
                return res.status(400).json({ success: false, message: 'Email already in use' });
            }
        }

        const user = await User.findByIdAndUpdate(req.user._id, updates, { new: true, runValidators: true }).select('-password');
        res.json({ success: true, user });
    } catch (err) {
        if (err.code === 11000) {
            return res.status(400).json({ success: false, message: 'Email already in use' });
        }
        console.error('Update profile error:', err.message);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
});

// ─── Upload and parse resume PDF ─────────────────────────────
r.post('/upload-resume', protect, aiLimiter, upload.single('resume'), async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ success: false, message: 'No file uploaded' });
        }
        
        // No mimetype check here: browsers send '', 'application/octet-stream',
        // or a wrong type for some valid PDFs. The %PDF- signature check below
        // is the authoritative content validation.
        if (!hasPdfSignature(req.file.path)) {
            return res.status(400).json({ success: false, message: 'Uploaded file is not a valid PDF' });
        }

        let text;
        try {
            const pdfService = require('../services/pdfService');
            text = await pdfService.extractTextFromPDF(req.file.path);
        } catch (extractErr) {
            console.error('PDF text extraction error:', extractErr.message);
            return res.status(400).json({ success: false, message: 'Could not extract text from PDF. The file may be image-based or empty.' });
        }

        if (!text || text.trim().length < 20) {
            return res.status(400).json({ success: false, message: 'Could not extract text from PDF. The file may be image-based or empty.' });
        }

        const prompt = `Extract the following resume text into structured JSON. Be thorough and extract ALL information.
Format:
{
  "skills": ["skill1", "skill2"],
  "experience": [{"title": "", "company": "", "location": "", "startDate": "", "endDate": "", "description": [""]}],
  "projects": [{"title": "", "description": [""], "technologies": [""], "github": "", "demo": ""}],
  "education": [{"degree": "", "institution": "", "year": "", "score": ""}],
  "certifications": ["cert1"],
  "summary": "professional summary",
  "phone": "phone number if found",
  "github": "github profile URL if found, else empty string",
  "linkedin": "linkedin profile URL if found, else empty string",
  "portfolio": "portfolio/personal website URL if found, else empty string",
  "location": "location if found, else empty string"
}
Resume Text:
${text}
`;
        
        const extractedJson = await aiService.generateJSON(prompt, 'You are an expert resume parser who extracts complete structured data.');

        // Update user profile
        const updateFields = {};
        if (extractedJson.skills) updateFields.skills = extractedJson.skills;
        if (extractedJson.experience) updateFields.experience = extractedJson.experience;
        if (extractedJson.projects) updateFields.projects = extractedJson.projects;
        if (extractedJson.education) updateFields.education = extractedJson.education;
        if (extractedJson.certifications) updateFields.certifications = extractedJson.certifications;
        if (extractedJson.summary) updateFields.summary = extractedJson.summary;
        if (extractedJson.phone) updateFields.phone = extractedJson.phone;
        if (extractedJson.github) updateFields.github = extractedJson.github;
        if (extractedJson.linkedin) updateFields.linkedin = extractedJson.linkedin;
        if (extractedJson.portfolio) updateFields.portfolio = extractedJson.portfolio;
        if (extractedJson.location) updateFields.location = extractedJson.location;

        const user = await User.findByIdAndUpdate(req.user._id, updateFields, { new: true }).select('-password');
        
        res.json({ success: true, extractedData: extractedJson, user });
    } catch (err) {
        console.error('Resume extraction error:', err.message);
        res.status(500).json({ success: false, message: 'Extraction failed' });
    } finally {
        if (req.file) {
            try { fs.unlinkSync(req.file.path); } catch {}
        }
    }
});

module.exports = r;
