const express = require('express');
const { protect } = require('../middleware/auth');
const { aiLimiter } = require('../middleware/rateLimit');
const upload = require('../middleware/upload');
const aiService = require('../services/aiService');
// ocrService/pdfGenerator are required lazily inside handlers: their
// heavy deps (tesseract.js, puppeteer-core, @sparticuz/chromium) must
// not load at cold start on serverless.
const Resume = require('../models/Resume');
const path = require('path');
const fs = require('fs');
const mongoose = require('mongoose');
const r = express.Router();

const isValidId = (id) => mongoose.Types.ObjectId.isValid(id);

// ─── Batch Match Jobs Against User Profile ─────────────────
// Accepts: multiple jdTexts (JSON array string) + multiple jobImages
r.post('/batch-match', protect, aiLimiter, upload.batch.array('jobImages', 4), async (req, res) => {
    try {
        const user = req.user;

        // Collect all JD texts
        let jdTexts = [];
        if (req.body.jdTexts) {
            try { jdTexts = JSON.parse(req.body.jdTexts); } catch { jdTexts = [req.body.jdTexts]; }
        }
        if (!Array.isArray(jdTexts)) jdTexts = [jdTexts];
        // Cap total prompt input: at most 10 JDs of 10000 chars each.
        jdTexts = jdTexts.slice(0, 10).map((t) => String(t).slice(0, 10000));

        // OCR each uploaded image and append its text
        if (req.files && req.files.length > 0) {
            const ocrService = require('../services/ocrService');
            for (const file of req.files) {
                try {
                    const ocrText = await ocrService.extractTextFromImage(file.path);
                    if (ocrText.trim()) jdTexts.push(ocrText);
                } catch (ocrErr) {
                    console.warn(`OCR failed for ${file.originalname}:`, ocrErr.message);
                } finally {
                    try { fs.unlinkSync(file.path); } catch {}
                }
            }
        }

        if (jdTexts.length === 0) {
            return res.status(400).json({ success: false, message: 'Please provide at least one JD text or image.' });
        }

        const userSkills = (user.skills || []).join(', ');
        const userSummary = user.summary || '';

        const batchPrompt = `You are an intelligent hiring assistant and skill matcher.

Candidate Skills: ${userSkills}
Candidate Summary: ${userSummary}

Below are ${jdTexts.length} job description(s). For each JD:
1. Extract the actual job title (remove noise words like "JOB POST", "Urgent", etc.), company name, and required skills.
2. Calculate a match_score (0-100) based on how well the candidate's skills match the JD's required skills.
3. If match_score >= 40, mark it as "matched": true. Otherwise "matched": false.
4. Return a reason string explaining the match or mismatch briefly.

JOB DESCRIPTIONS:
${jdTexts.map((jd, i) => `--- JD #${i + 1} ---\n${jd}`).join('\n\n')}

Return a JSON object strictly in this format:
{
  "jobs": [
    {"index":0,"job_title":"","company_name":"","skills_required":[],"keywords":[],"match_score":85,"matched":true,"reason":""}
  ]
}
`;

        const results = await aiService.generateJSON(batchPrompt, 'You are an expert HR tech recruiter and skill matcher.');
        let jobList = Array.isArray(results) ? results : (results.jobs || results.results || results.matches || results.data || []);
        
        // Safety check to ensure we have an array
        if (!Array.isArray(jobList)) jobList = [];

        const matched = jobList.filter(j => j.matched);
        const skipped = jobList.filter(j => !j.matched);

        res.json({
            success: true,
            total: jobList.length,
            matchedCount: matched.length,
            skippedCount: skipped.length,
            matched,
            skipped
        });
    } catch (err) {
        console.error('Batch match error:', err);
        res.status(500).json({ success: false, message: 'Batch match failed' });
    }
});

// ─── Parse Job Description ─────────────────────────────────
r.post('/parse-job', protect, aiLimiter, upload.single('jobImage'), async (req, res) => {
    try {
        let jobText = req.body.jobText || '';

        if (req.file) {
            try {
                const ocrService = require('../services/ocrService');
                const ocrText = await ocrService.extractTextFromImage(req.file.path);
                jobText += '\n' + ocrText;
            } catch (ocrErr) {
                console.error('OCR failed for job image:', ocrErr.message);
                return res.status(400).json({ success: false, message: 'Could not read text from the uploaded image' });
            }
        }

        if (!jobText.trim()) {
            return res.status(400).json({ success: false, message: 'Please provide job text or upload an image.' });
        }

        const prompt = `Extract details from this job description into JSON.
- "job_title": Clean up the job title. Extract only the actual role name (e.g. "React.js Developer", "Frontend Engineer"). Strictly remove extra noise words like "- JOB POST", "Urgent Hiring", "Remote", etc.
- "company_name": Name of the hiring company.
- "skills_required": ONLY actual technical skills, frameworks, tools, methodologies. DO NOT include perks, salary, location, or policies.
- "keywords": Same rule as skills_required.
- "responsibilities": Key job responsibilities as short phrases.
{
  "job_title": "",
  "company_name": "",
  "skills_required": [],
  "keywords": [],
  "responsibilities": []
}
CRITICAL: Return ONLY valid JSON exactly matching the structure above. No markdown, no extra text, no trailing commas.
Job Description:
${jobText}
`;
        const jobData = await aiService.generateJSON(prompt, 'You are an HR tech expert who extracts structured data from job postings.');
        res.json({ success: true, jobData });
    } catch (err) {
        console.error('Parse job error:', err.message);
        res.status(500).json({ success: false, message: 'Failed to parse job' });
    } finally {
        if (req.file) {
            try { fs.unlinkSync(req.file.path); } catch {}
        }
    }
});

// ─── Generate Full Application ──────────────────────────────
r.post('/generate-application', protect, aiLimiter, async (req, res) => {
    try {
        const { jobData, options = { resume: true, email: true, coverLetter: false } } = req.body;
        const user = req.user;

        if (!jobData || !jobData.job_title) {
            return res.status(400).json({ success: false, message: 'Invalid job data' });
        }

        const jdSkills = (jobData.keywords || []).concat(jobData.skills_required || []).join(', ');
        const jdResp = (jobData.responsibilities || []).join(', ');
        const targetRole = jobData.job_title;

        const userProfile = JSON.stringify({
            name: user.name,
            email: user.email,
            phone: user.phone || '[Your Phone]',
            location: user.location,
            openToRemote: user.openToRemote,
            openToRelocate: user.openToRelocate,
            skills: user.skills,
            experience: user.experience,
            projects: user.projects,
            education: user.education,
            certifications: user.certifications,
            summary: user.summary
        });

        const masterSys = 'You are an intelligent hiring assistant.';

        // ─── Build parallel prompts ─────────────────────────────────────
        const resumePrompt = `You are an advanced AI Resume Engine.
Generate a tailored, ATS-friendly 1-page resume strictly focused on the requested role.

Job Description:
Title: ${targetRole}
Company: ${jobData.company_name || ''}
Required Skills & Keywords: ${jdSkills}
Responsibilities: ${jdResp}

Candidate Profile:
${userProfile}

CRITICAL RULES:
- Keep content concise, impactful, and ATS-optimized.
- NEVER use Markdown formatting like **asterisks** or hashtags.
- Clean up the job title. Remove extra words like "- JOB POST".
- Resume summary MUST be written specifically for the target job title "${targetRole}". Frame the candidate AS a "${targetRole}". Reference the JD's required skills.
- Resume headline/title must match the target role.
- NO FABRICATION: state exact experience duration from startDate/endDate. Do not exaggerate.

Return ONLY valid JSON matching exactly this format:
{
  "summary": "",
  "skills": { "Category": ["skill"] },
  "experience": [{"title": "", "company": "", "location": "", "startDate": "", "endDate": "", "description": [""] }],
  "projects": [{"title": "", "technologies": [""], "description": [""], "github": "", "demo": "" }],
  "education": [{"degree": "", "institution": "", "year": "", "score": ""}],
  "certifications": [""]
}`;

        const emailPrompt = `You are an intelligent hiring assistant. Write a short professional cold email (under 100 words) for a job application.

Job: ${targetRole} at ${jobData.company_name || ''}
Required Skills: ${jdSkills}

Candidate Profile:
${userProfile}

RULES:
- Mention the role, 1 relevant project, location/WFH match.
- Keep under 100 words.
- ALWAYS include the user's phone number and email ID at the very end.
- Professional tone, no markdown.

Return ONLY plain text. No JSON, no markdown code blocks.`;

        const coverLetterPrompt = `You are an intelligent hiring assistant. Write a professional cover letter for a job application.

Job: ${targetRole} at ${jobData.company_name || ''}
Required Skills: ${jdSkills}

Candidate Profile:
${userProfile}

RULES:
- Be professional, highlight value proposition.
- ALWAYS include the user's phone number and email ID at the very end.
- No markdown.

Return ONLY plain text. No JSON, no markdown code blocks.`;

        // ─── Run AI calls in parallel ───────────────────────────────────
        const results = {};
        const tasks = [];

        if (options.resume) {
            tasks.push(
                aiService.generateJSON(resumePrompt, masterSys)
                    .then(data => { results.resume = data; })
                    .catch(err => {
                        console.error('Resume generation failed:', err.message);
                        results.resume = null;
                    })
            );
        }
        if (options.email) {
            tasks.push(
                aiService.generateText(emailPrompt, masterSys)
                    .then(data => { results.email = data; })
                    .catch(err => {
                        console.error('Email generation failed:', err.message);
                        results.email = null;
                    })
            );
        }
        if (options.coverLetter) {
            tasks.push(
                aiService.generateText(coverLetterPrompt, masterSys)
                    .then(data => { results.coverLetter = data; })
                    .catch(err => {
                        console.error('Cover letter generation failed:', err.message);
                        results.coverLetter = null;
                    })
            );
        }

        await Promise.all(tasks);
        const resumeData = results.resume || null;
        const emailResult = results.email
            ? { subject: `Application for ${targetRole}`, body: results.email }
            : null;
        const coverLetterResult = results.coverLetter || null;

        if (options.resume && resumeData) {
            resumeData.name = user.name;
            resumeData.email = user.email;
            resumeData.phone = user.phone || '';
            resumeData.github = user.github || '';
            resumeData.linkedin = user.linkedin || '';
            resumeData.portfolio = user.portfolio || '';
            resumeData.location = user.location || '';
            resumeData.openToRemote = user.openToRemote || false;
            resumeData.openToRelocate = user.openToRelocate || false;
        }

        // Step 3: Compile to PDF via HTML + Puppeteer
        const safeUserName = user.name || 'User';
        const safeJobRole = jobData.job_title || 'Role';
        const safeCompany = jobData.company_name || 'Company';
        
        let pdfResult = null;
        if (options.resume) {
            try {
                const pdfGenerator = require('../services/pdfGenerator');
                pdfResult = await pdfGenerator.generatePdf(
                    resumeData,
                    safeUserName,
                    safeJobRole,
                    safeCompany,
                    jobData.job_title
                );
            } catch (pdfErr) {
                console.error('⚠ PDF Generation failed:', pdfErr.message);
            }
        }

        // Simple keyword match score (parallel generation no longer returns a combined ATS score)
        const foundKeywords = (jobData.skills_required || []).filter((kw) =>
            (user.skills || []).some(
                (us) => us.toLowerCase().includes(kw.toLowerCase()) || kw.toLowerCase().includes(us.toLowerCase())
            )
        );
        const score = foundKeywords.length > 0 ? Math.min(100, Math.round((foundKeywords.length / Math.max(1, jobData.skills_required.length)) * 100)) : 0;
        const missingKws = (jobData.skills_required || []).filter(
            (kw) => !foundKeywords.includes(kw)
        );

        // Step 5: Save to history
        const resumeHistory = await Resume.create({
            userId: user._id,
            jobTitle: jobData.job_title,
            companyName: jobData.company_name,
            contentJson: resumeData,
            emailSubject: emailResult?.subject || null,
            emailDraft: emailResult?.body || null,
            coverLetterDraft: coverLetterResult,
            keywordScore: score,
            matchedKeywords: foundKeywords,
            missingKeywords: missingKws,
            pdfFile: pdfResult ? pdfResult.filename : null
        });

        res.json({
            success: true,
            resume: resumeHistory,
            email: emailResult,
            coverLetter: coverLetterResult,
            resumeData: options.resume ? resumeData : null,
            pdfUrl: pdfResult ? `/job/pdf/${resumeHistory._id}` : null,
            score,
            matchedKeywords: foundKeywords,
            missingKws
        });

    } catch (err) {
        console.error('Generate application error:', err);
        res.status(500).json({ success: false, message: 'Generation failed' });
    }
});

// ─── Resume History ──────────────────────────────────────────
r.get('/history', protect, async (req, res) => {
    try {
        const resumes = await Resume.find({ userId: req.user._id })
            .sort({ createdAt: -1 })
            .lean();
        res.json({ success: true, resumes });
    } catch (err) {
        res.status(500).json({ success: false, message: 'Failed to fetch history' });
    }
});

// ─── Get Single Resume ───────────────────────────────────────
r.get('/resume/:id', protect, async (req, res) => {
    try {
        if (!isValidId(req.params.id)) return res.status(404).json({ success: false, message: 'Resume not found' });
        const resume = await Resume.findOne({ _id: req.params.id, userId: req.user._id }).lean();
        if (!resume) return res.status(404).json({ success: false, message: 'Resume not found' });
        res.json({ success: true, resume });
    } catch (err) {
        res.status(500).json({ success: false, message: 'Failed to fetch resume' });
    }
});

// ─── Delete Resume ───────────────────────────────────────────
r.delete('/resume/:id', protect, async (req, res) => {
    try {
        if (!isValidId(req.params.id)) return res.status(404).json({ success: false, message: 'Resume not found' });
        const resume = await Resume.findOneAndDelete({ _id: req.params.id, userId: req.user._id });
        if (!resume) return res.status(404).json({ success: false, message: 'Resume not found' });
        res.json({ success: true, message: 'Resume deleted' });
    } catch (err) {
        res.status(500).json({ success: false, message: 'Failed to delete resume' });
    }
});

// ─── Regenerate PDF from existing resume data ────────────────
r.post('/regenerate-pdf/:id', protect, async (req, res) => {
    try {
        if (!isValidId(req.params.id)) return res.status(404).json({ success: false, message: 'Resume not found' });
        const resume = await Resume.findOne({ _id: req.params.id, userId: req.user._id });
        if (!resume) return res.status(404).json({ success: false, message: 'Resume not found' });

        const pdfGenerator = require('../services/pdfGenerator');
        const resumeData = { ...resume.contentJson };
        // Allow overriding resume data if user edited it
        if (req.body.resumeData) {
            Object.assign(resumeData, req.body.resumeData);
        }

        const safeUserName = (req.user.name || 'user').replace(/\s+/g, '').toLowerCase();
        const safeJobRole = (resume.jobTitle || 'role').replace(/\s+/g, '').toLowerCase();
        const safeCompany = (resume.companyName || 'company').replace(/\s+/g, '').toLowerCase();

        const pdfResult = await pdfGenerator.generatePdf(
            resumeData,
            safeUserName,
            safeJobRole,
            safeCompany,
            resume.jobTitle
        );
        
        resume.pdfFile = pdfResult.filename;
        resume.contentJson = resumeData;
        await resume.save();

        res.json({
            success: true,
            pdfUrl: `/job/pdf/${resume._id}`,
            filename: pdfResult.filename
        });
    } catch (err) {
        console.error('Regenerate PDF error:', err);
        res.status(500).json({ success: false, message: 'PDF regeneration failed' });
    }
});

// ─── Download/Serve PDF on demand ────────────────────────────
r.get('/pdf/:id', protect, async (req, res) => {
    try {
        if (!isValidId(req.params.id)) return res.status(404).json({ success: false, message: 'Resume not found' });
        const resume = await Resume.findOne({ _id: req.params.id, userId: req.user._id });
        if (!resume) return res.status(404).json({ success: false, message: 'Resume not found' });

        const pdfGenerator = require('../services/pdfGenerator');
        const { pdfPath, filename } = await pdfGenerator.generatePdf(
            resume.contentJson,
            String(req.user._id),
            String(resume._id),
            'resume',
            resume.jobTitle
        );
        res.download(pdfPath, filename);
    } catch (err) {
        res.status(500).json({ success: false, message: 'PDF download failed' });
    }
});

// ─── Preview Resume HTML ─────────────────────────────────────
r.post('/preview-html', protect, async (req, res) => {
    try {
        const { resumeData } = req.body;
        
        if (!resumeData) {
            return res.status(400).json({ success: false, message: 'Resume data is required' });
        }

        const pdfGenerator = require('../services/pdfGenerator');
        const { valid, errors } = pdfGenerator.validateResumeData(resumeData);
        if (!valid) {
            return res.status(400).json({ success: false, message: `Invalid data: ${errors.join('; ')}` });
        }

        const html = await pdfGenerator.renderHtml(
            resumeData,
            req.body.jobTitle || null
        );
        
        res.json({ success: true, html });
    } catch (err) {
        console.error('Preview HTML error:', err);
        res.status(500).json({ success: false, message: 'HTML preview failed' });
    }
});

module.exports = r;
