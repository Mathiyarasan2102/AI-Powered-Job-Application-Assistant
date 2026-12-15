const express = require('express');
const { protect } = require('../middleware/auth');
const { aiLimiter } = require('../middleware/rateLimit');
const upload = require('../middleware/upload');
const aiService = require('../services/aiService');
// ocrService/pdfGenerator are required lazily inside handlers: their
// heavy deps (tesseract.js, puppeteer-core, @sparticuz/chromium) must
// not load at cold start on serverless.
const Resume = require('../models/Resume');
const { normalizeResumeData } = require('../utils/resumeData');
const { buildFallbackEmail, buildFallbackCoverLetter } = require('../utils/fallbackDocs');
const { detectRoleList, collectRoleTitles, titleImpliedSkills, scoreTitleMatch, candidateCorpus, scoreRoles, sameRoleTitle, normalizeTitle } = require('../utils/multiRole');
const atsResumeSkill = require('../prompts/atsResumeSkill');
const coldEmailSkill = require('../prompts/coldEmailSkill');
const coverLetterSkill = require('../prompts/coverLetterSkill');
const path = require('path');
const fs = require('fs');
const mongoose = require('mongoose');
const r = express.Router();

const isValidId = (id) => mongoose.Types.ObjectId.isValid(id);

// ─── Email / cover letter cleanup ────────────────────────────
// The prompts below demand structure, but models still return
// markdown, collapsed line breaks, or a missing signature block.
// Guarantee the professional shape server-side instead of trusting
// the model: strip markdown, normalize paragraph breaks, and make
// sure name + phone + email are always present at the end.
function cleanProse(text) {
    return String(text || '')
        .replace(/\r\n?/g, '\n')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/__([^_]+)__/g, '$1')
        .replace(/`([^`]+)`/g, '$1')
        .split('\n')
        .map((line) => line.replace(/^#{1,6}\s*/, '').replace(/[ \t]+$/, ''))
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

function contactLines(user) {
    return [user.phone, user.email, user.portfolio, user.github]
        .map((v) => String(v || '').trim())
        .filter(Boolean);
}

function ensureEmailSignature(body, user) {
    const cleaned = cleanProse(body);
    if (!cleaned) return cleaned;
    const hasEmail = user.email && cleaned.includes(user.email);
    const hasPhone = !user.phone || cleaned.includes(user.phone);
    if (hasEmail && hasPhone) return cleaned;
    const lines = contactLines(user).join(' | ');
    return `${cleaned}\n\nBest regards,\n${user.name || ''}${lines ? `\n${lines}` : ''}`.trim();
}

function ensureCoverSignature(text, user) {
    const cleaned = cleanProse(text);
    if (!cleaned) return cleaned;
    const hasEmail = user.email && cleaned.includes(user.email);
    const hasPhone = !user.phone || cleaned.includes(user.phone);
    if (hasEmail && hasPhone) return cleaned;
    const lines = contactLines(user).join(' | ');
    if (!lines) return cleaned;
    const signoff = cleaned.includes(user.name) ? '' : `\n${user.name || ''}`;
    return `${cleaned}\n${signoff}\n${lines}`.replace(/\n{3,}/g, '\n\n').trim();
}

// ─── HR email extraction ─────────────────────────────────────
// The mail button pre-fills the To: field when the JD (text or OCR'd
// screenshot) contains a recruiter/HR address. The AI is asked to
// extract it, but email-shaped strings are trivially findable with a
// regex, so detection never depends on model compliance: a valid AI
// value wins, otherwise scan the raw JD text, preferring addresses
// whose local part looks like HR/recruiting over generic ones.
const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

function isUsableHrEmail(val, excludeEmail) {
    const e = String(val || '').trim();
    if (!EMAIL_RE.test(e)) return null;
    if (excludeEmail && e.toLowerCase() === String(excludeEmail).toLowerCase()) return null;
    if (/no-?reply|mailer-daemon/i.test(e)) return null;
    return e;
}

function extractHrEmail(text, excludeEmail) {
    const matches = String(text || '').match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || [];
    let best = null;
    let bestScore = -1;
    for (const raw of matches) {
        const e = isUsableHrEmail(raw, excludeEmail);
        if (!e) continue;
        const local = e.split('@')[0];
        const score = /(hr|recruit|career|hiring|talent|job)/i.test(local) ? 1 : 0;
        if (score > bestScore) {
            best = e;
            bestScore = score;
        }
    }
    return best || '';
}

function resolveHrEmail(aiCandidate, jdText, excludeEmail) {
    return isUsableHrEmail(aiCandidate, excludeEmail) || extractHrEmail(jdText, excludeEmail);
}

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
1. Extract the actual job title (remove noise words like "JOB POST", "Urgent", etc.), company name, required skills, and the HR/recruiter email address ("hr_email") if one is explicitly present in the JD text — otherwise "".
2. MULTI-ROLE POSTER CASE: one source item may list SEVERAL distinct open positions with no JD text and no skills list (e.g. an "OPEN POSITIONS:" hiring-poster image). Emit ONE job entry PER POSITION, all sharing that source's index. Fix OCR spelling in titles (e.g. "Ul/UX" -> "UI/UX"). For a title-only position, set skills_required to the core skills the title plainly implies (MERN Stack Engineer -> ["MongoDB","Express.js","React","Node.js"]; UI/UX Designer -> ["UI Design","UX Design","Figma"]) or [] if none are obvious, and judge match_score from the title keywords against the candidate's skills/summary.
3. Calculate a match_score (0-100) based on how well the candidate's skills match the JD's required skills.
4. If match_score >= 40, mark it as "matched": true. Otherwise "matched": false.
5. Return a reason string explaining the match or mismatch briefly.

JOB DESCRIPTIONS:
${jdTexts.map((jd, i) => `--- JD #${i + 1} ---\n${jd}`).join('\n\n')}

Return a JSON object strictly in this format:
{
  "jobs": [
    {"index":0,"job_title":"","company_name":"","hr_email":"","skills_required":[],"match_score":85,"matched":true,"reason":""}
  ]
}
`;

        const results = await aiService.generateJSON(batchPrompt, 'You are an expert HR tech recruiter and skill matcher.');
        let jobList = Array.isArray(results) ? results : (results.jobs || results.results || results.matches || results.data || []);
        
        // Safety check to ensure we have an array
        if (!Array.isArray(jobList)) jobList = [];

        // Guarantee hr_email on every job: validated AI value first,
        // else regex-scan that JD's raw text (covers OCR'd screenshots).
        jobList = jobList.map((job, idx) => ({
            ...job,
            hr_email: resolveHrEmail(job.hr_email, jdTexts[job.index ?? idx] || '', user.email),
        }));

        // Guarantee multi-role posters expand per role: when the AI
        // collapsed a source listing several OPEN POSITIONS into one
        // job, append the missing titles with deterministic scores.
        // (Multiple jobs may share one source index from here on.)
        const corpus = candidateCorpus(user);
        const expanded = [];
        jobList.forEach((job, idx) => {
            expanded.push(job);
            const srcIdx = job.index ?? idx;
            const detected = detectRoleList(jdTexts[srcIdx] || '');
            if (detected.length < 2) return;
            const siblings = jobList.filter((j, jIdx) => (j.index ?? jIdx) === srcIdx);
            for (const title of detected) {
                const already = siblings.some((j) => sameRoleTitle(j.job_title, title))
                    || expanded.some((j) => (j.index ?? -1) === srcIdx && sameRoleTitle(j.job_title, title));
                if (already) continue;
                const score = scoreTitleMatch(title, corpus);
                expanded.push({
                    index: srcIdx,
                    job_title: title,
                    company_name: job.company_name || '',
                    hr_email: job.hr_email || '',
                    skills_required: titleImpliedSkills(title),
                    match_score: score,
                    matched: score >= 40,
                    reason: score >= 40
                        ? 'Title-only poster role matched from your profile skills.'
                        : 'Title-only poster role; few title keywords match your profile.',
                });
            }
        });
        jobList = expanded;

        // Drop title-less entries: their Generate button would 400
        // ("Invalid job data") downstream. Poster sources keep their
        // expanded per-role jobs above.
        jobList = jobList.filter((j) => String(j.job_title || '').trim());

        // Stable unique id per job: source index is no longer unique
        // when one poster expands into several roles.
        jobList = jobList.map((job, idx) => ({ ...job, job_id: idx }));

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
- "responsibilities": Key job responsibilities as short phrases.
- "hr_email": The HR/recruiter contact email address if one is explicitly present in the job description. Otherwise "".
- "open_positions": MULTI-ROLE POSTER CASE — if the text lists SEVERAL distinct open roles and no single role (e.g. an "OPEN POSITIONS:" hiring poster with titles only, no JD/skills), set "job_title" to "", "skills_required" and "responsibilities" to [], and list EVERY role title in "open_positions", cleaned up with OCR spelling fixed ("Ul/UX" -> "UI/UX", "Mechnical" -> "Mechanical"). Otherwise [].
{
  "job_title": "",
  "company_name": "",
  "skills_required": [],
  "responsibilities": [],
  "hr_email": "",
  "open_positions": []
}
CRITICAL: Return ONLY valid JSON exactly matching the structure above. No markdown, no extra text, no trailing commas.
Job Description:
${jobText}
`;
        const jobData = await aiService.generateJSON(prompt, 'You are an HR tech expert who extracts structured data from job postings.');
        // Deterministic guarantee: validated AI value, else regex
        // scan of the raw JD text (works for OCR'd screenshot text too).
        jobData.hr_email = resolveHrEmail(jobData.hr_email, jobText, req.user?.email);

        // Multi-role poster: AI titles first, else deterministic
        // detection in the raw text. With 2+ roles the client asks
        // which role to tailor for instead of generating for a
        // mashed-up title; skills are title-implied per role since
        // posters list none. Title-only single jobs get the same
        // title-implied skills fill.
        const aiTitles = (Array.isArray(jobData.open_positions) ? jobData.open_positions : [])
            .map((p) => (typeof p === 'string' ? p : p?.title || p?.job_title || ''))
            .map((t) => String(t).trim())
            .filter(Boolean);
        const detectedTitles = detectRoleList(jobText);
        const roleTitles = aiTitles.length >= 2 ? aiTitles : (detectedTitles.length >= 2 ? detectedTitles : aiTitles);
        const seenTitles = new Set();
        const uniqueTitles = roleTitles.filter((t) => {
            const key = normalizeTitle(t);
            if (!key || seenTitles.has(key)) return false;
            seenTitles.add(key);
            return true;
        });
        if (uniqueTitles.length >= 2) {
            // Compare every role against the candidate's skills and
            // mark the best match — the client pre-picks it for the user.
            jobData.open_positions = scoreRoles(uniqueTitles, candidateCorpus(req.user));
            jobData.job_title = '';
            jobData.skills_required = [];
            jobData.responsibilities = [];
        } else {
            delete jobData.open_positions;
            if (!jobData.job_title && uniqueTitles.length === 1) jobData.job_title = uniqueTitles[0];
            // Last-resort title recovery: AI left the title empty (or
            // non-compliant on a poster) — take the first role the
            // detector finds in the raw text before giving up.
            if (!jobData.job_title) {
                jobData.job_title = collectRoleTitles(jobText)[0] || '';
            }
            if (jobData.job_title && !(jobData.skills_required || []).length) {
                jobData.skills_required = titleImpliedSkills(jobData.job_title);
            }
        }
        // Never hand the client an empty title without roles to pick
        // from: generate-application would 400 with a cryptic
        // "Invalid job data" far from the cause. (Multi-role branch
        // above sets job_title '' + open_positions on purpose.)
        if (!jobData.job_title && !(jobData.open_positions || []).length) {
            return res.status(400).json({
                success: false,
                message: 'Could not find a job title in this posting. Add the role name to the text, or use Batch mode with the poster image.',
            });
        }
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
            return res.status(400).json({ success: false, message: 'Invalid job data: missing job_title' });
        }

        const jdSkills = (jobData.skills_required || []).join(', ');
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

        const masterSys = 'You are a senior technical recruiter and professional career writer with 10+ years of hiring experience. You write concise, specific, evidence-based application documents. Every claim must be supported by the candidate profile — you never invent employers, projects, dates, durations, metrics, company facts, or skills the candidate does not have.';

        // ─── Build parallel prompts ────────────────────────────────────────────
        // Prompt text lives in backend/prompts/*Skill.js, loaded only
        // for the pieces requested. Verified byte-identical to the
        // former inline prompts before extraction.
        const promptCtx = {
            targetRole,
            companyName: jobData.company_name || '',
            jdSkills,
            jdResp,
            userProfile,
            candidateName: user.name,
        };
        const resumePrompt = options.resume ? atsResumeSkill.buildPrompt(promptCtx) : '';
        const emailPrompt = options.email ? coldEmailSkill.buildPrompt(promptCtx) : '';
        const coverLetterPrompt = options.coverLetter ? coverLetterSkill.buildPrompt(promptCtx) : '';

        // ─── Run AI calls in parallel ───────────────────────────────────
        // Per-piece token caps + budgets sized to the actual output:
        // asking every piece for up to 8192 tokens made free models
        // slow and truncation-prone (the main cause of pieces going
        // missing). Email (~1500) and cover letter (~2500) fail fast
        // into their deterministic fallbacks; the resume keeps the
        // full default budget.
        const results = {};
        const tasks = [];

        if (options.resume) {
            tasks.push(
                aiService.generateJSON(resumePrompt, masterSys, atsResumeSkill.maxTokens, { budgetMs: atsResumeSkill.budgetMs })
                    .then(data => { results.resume = data; })
                    .catch(err => {
                        console.error('Resume generation failed:', err.message);
                        results.resume = null;
                    })
            );
        }
        if (options.email) {
            tasks.push(
                aiService.generateJSON(emailPrompt, masterSys, coldEmailSkill.maxTokens, { budgetMs: coldEmailSkill.budgetMs })
                    .then(data => { results.email = data; })
                    .catch(err => {
                        console.error('Email generation failed:', err.message);
                        results.email = null;
                    })
            );
        }
        if (options.coverLetter) {
            tasks.push(
                aiService.generateJSON(coverLetterPrompt, masterSys, coverLetterSkill.maxTokens, { budgetMs: coverLetterSkill.budgetMs })
                    .then(data => { results.coverLetter = data; })
                    .catch(err => {
                        console.error('Cover letter generation failed:', err.message);
                        results.coverLetter = null;
                    })
            );
        }

        await Promise.all(tasks);

        // Keyword match — computed before fallbacks so deterministic
        // documents can cite the skills the candidate actually matches.
        const foundKeywords = (jobData.skills_required || []).filter((kw) =>
            (user.skills || []).some(
                (us) => us.toLowerCase().includes(kw.toLowerCase()) || kw.toLowerCase().includes(us.toLowerCase())
            )
        );
        const score = foundKeywords.length > 0 ? Math.min(100, Math.round((foundKeywords.length / Math.max(1, jobData.skills_required.length)) * 100)) : 0;
        const missingKws = (jobData.skills_required || []).filter(
            (kw) => !foundKeywords.includes(kw)
        );

        // Pieces served by deterministic profile fallbacks rather than
        // the AI — surfaced to the client so the preview can label
        // them and offer a one-click AI regeneration.
        const fallbacksUsed = [];

        // Never trust the AI to reproduce the profile: merge its
        // tailoring over the profile deterministically so a failed
        // or truncated call still yields a complete resume instead
        // of a partial one (or null).
        const resumeData = options.resume
            ? normalizeResumeData(results.resume, user, targetRole)
            : null;

        if (options.resume && !results.resume) fallbacksUsed.push('resume');

        // A requested piece is never null: AI output when usable,
        // deterministic profile document otherwise (same guarantee
        // the resume fallback already provided).
        const defaultSubject = `Application for the ${targetRole} role — ${user.name}`;
        let emailResult = null;
        if (options.email) {
            const aiBody = results.email ? ensureEmailSignature(results.email.body, user) : '';
            if (aiBody) {
                emailResult = {
                    subject: cleanProse(results.email.subject) || defaultSubject,
                    body: aiBody,
                };
            } else {
                const fallback = buildFallbackEmail(user, jobData, foundKeywords);
                emailResult = {
                    subject: fallback.subject,
                    body: ensureEmailSignature(fallback.body, user),
                };
                fallbacksUsed.push('email');
            }
        }

        let coverLetterResult = null;
        if (options.coverLetter) {
            const rawCover = results.coverLetter?.coverLetter || null;
            const aiCover = rawCover ? ensureCoverSignature(rawCover, user) : '';
            if (aiCover) {
                coverLetterResult = aiCover;
            } else {
                coverLetterResult = ensureCoverSignature(
                    buildFallbackCoverLetter(user, jobData, foundKeywords), user
                );
                fallbacksUsed.push('coverLetter');
            }
        }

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

        // PDF is generated on demand via GET /pdf/:id — no need to render
        // it here (it was previously generated twice per application).

        // Step 5: Save to history
        const resumeHistory = await Resume.create({
            userId: user._id,
            jobTitle: jobData.job_title,
            companyName: jobData.company_name,
            hrEmail: jobData.hrEmail || jobData.hr_email || '',
            contentJson: resumeData,
            emailSubject: emailResult?.subject || null,
            emailDraft: emailResult?.body || null,
            coverLetterDraft: coverLetterResult,
            keywordScore: score,
            matchedKeywords: foundKeywords,
            missingKeywords: missingKws
        });

        res.json({
            success: true,
            resume: resumeHistory,
            email: emailResult,
            coverLetter: coverLetterResult,
            resumeData: options.resume ? resumeData : null,
            pdfUrl: options.resume && resumeData ? `/job/pdf/${resumeHistory._id}` : null,
            fallbacksUsed,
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

// ─── Persist edited resume data (PDF renders on demand) ──────
r.post('/regenerate-pdf/:id', protect, async (req, res) => {
    try {
        if (!isValidId(req.params.id)) return res.status(404).json({ success: false, message: 'Resume not found' });
        const resume = await Resume.findOne({ _id: req.params.id, userId: req.user._id });
        if (!resume) return res.status(404).json({ success: false, message: 'Resume not found' });

        // Allow overriding resume data if user edited it; the actual PDF
        // is generated on demand by GET /pdf/:id.
        if (req.body.resumeData) {
            resume.contentJson = { ...resume.contentJson, ...req.body.resumeData };
            await resume.save();
        }

        res.json({
            success: true,
            pdfUrl: `/job/pdf/${resume._id}`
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

        // Heal resumes saved before the completeness fix (partial
        // AI output) by re-merging with the current profile, then
        // re-apply the identity/header fields from the user record.
        // Idempotent for resumes generated after the fix.
        const user = req.user;
        const healed = {
            ...normalizeResumeData(resume.contentJson, user, resume.jobTitle || ''),
            name: user.name,
            email: user.email,
            phone: user.phone || '',
            github: user.github || '',
            linkedin: user.linkedin || '',
            portfolio: user.portfolio || '',
            location: user.location || '',
            openToRemote: user.openToRemote || false,
            openToRelocate: user.openToRelocate || false,
        };

        const pdfGenerator = require('../services/pdfGenerator');
        const { pdfPath, filename } = await pdfGenerator.generatePdf(
            healed,
            user.name,
            resume.jobTitle || 'Software Engineer',
            resume.companyName || '',
            resume.jobTitle
        );
        res.download(pdfPath, filename);
    } catch (err) {
        res.status(500).json({ success: false, message: 'PDF download failed' });
    }
});

module.exports = r;
