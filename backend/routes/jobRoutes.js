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
2. Calculate a match_score (0-100) based on how well the candidate's skills match the JD's required skills.
3. If match_score >= 40, mark it as "matched": true. Otherwise "matched": false.
4. Return a reason string explaining the match or mismatch briefly.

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
{
  "job_title": "",
  "company_name": "",
  "skills_required": [],
  "responsibilities": [],
  "hr_email": ""
}
CRITICAL: Return ONLY valid JSON exactly matching the structure above. No markdown, no extra text, no trailing commas.
Job Description:
${jobText}
`;
        const jobData = await aiService.generateJSON(prompt, 'You are an HR tech expert who extracts structured data from job postings.');
        // Deterministic guarantee: validated AI value, else regex
        // scan of the raw JD text (works for OCR'd screenshot text too).
        jobData.hr_email = resolveHrEmail(jobData.hr_email, jobText, req.user?.email);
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
- COMPLETENESS: Include EVERY experience, project, education entry, and certification from the candidate profile. Never drop a section, never return an empty array for a section the profile has, and never return an empty category string or empty skill/bullet. The output must be a finished resume, not a draft.
- Keep content concise, impactful, and ATS-optimized.
- NEVER use Markdown formatting like **asterisks** or hashtags.
- Clean up the job title. Remove extra words like "- JOB POST".
- Resume summary MUST be written specifically for the target job title "${targetRole}". Frame the candidate AS a "${targetRole}". 2-3 lines (45-60 words): target role, the JD's required skills the candidate ACTUALLY has, strongest evidence (internship/projects), nothing else. No generic filler.
- Resume headline/title must match the target role.
- Skills: group ONLY skills from the profile into logical categories (e.g. Frontend, Backend, Database, Tools). Every profile skill must appear. NEVER add a JD skill the candidate does not have — tailoring means reordering and emphasizing real skills, not inventing them.
- Bullets: 3-5 per experience entry, 2-3 per project. Start each with a strong action verb (Built, Designed, Implemented, Integrated, Deployed, Optimized). One concrete technology or responsibility per bullet. No keyword-stuffed sentences that list ten tools in a row.
- NO FABRICATION: state exact experience duration from startDate/endDate. Do not invent metrics, percentages, users, awards, or achievements not present in the profile. If the profile has no number, describe the work done without inventing results.
- Copy education and certification entries exactly as given (degree, institution, year, score).

Return ONLY valid JSON matching exactly this format:
{
  "summary": "",
  "skills": { "Category": ["skill"] },
  "experience": [{"title": "", "company": "", "location": "", "startDate": "", "endDate": "", "description": [""] }],
  "projects": [{"title": "", "technologies": [""], "description": [""], "github": "", "demo": "" }],
  "education": [{"degree": "", "institution": "", "year": "", "score": ""}],
  "certifications": [""]
}`;

        const emailPrompt = `You are a senior technical recruiter writing a cold email for a job application. Write the email a strong real candidate would send: specific, structured, and easy to scan in 10 seconds. Do not write a resume summary squeezed into one paragraph.

Job: ${targetRole} at ${jobData.company_name || ''}
Required Skills: ${jdSkills}
Responsibilities: ${jdResp}

Candidate Profile:
${userProfile}

STRUCTURE — the body MUST have exactly these parts, separated by a blank line (\\n\\n in the JSON string):
1. Greeting line: "Dear Hiring Team,"
2. Opening (2 sentences max): state the exact role and company you are applying for, then one sentence naming the strongest match between the candidate and this JD (a real project or internship duty tied to a required skill). No "I am writing to express my interest".
3. Evidence (3-4 sentences): the candidate's most relevant internship experience and ONE project, each tied to a specific JD requirement, using concrete technologies from the profile. State exact facts only — real company name, real role, real dates if mentioned. No invented metrics.
4. Availability (1 sentence): location from the profile, remote/relocation only if the profile flags say so, and joining availability ONLY if the profile states it. If unsure, omit this sentence rather than inventing.
5. Close (1-2 sentences): "My resume is attached for your review. I would welcome the opportunity to discuss how my experience with <top matched skill> can contribute to your team." Do not beg, do not over-promise.
6. Signature block on its own lines, exactly:
Best regards,
${user.name}
<phone from profile> | <email from profile>
<portfolio or GitHub from profile, only if present>

RULES:
- 120-150 words total including the signature block.
- Subject line format: "Application for the ${targetRole} role — ${user.name}". Nothing else.
- BANNED phrases: "I am writing to express my interest", "perfect fit", "team player", "quick learner", "hardworking", "I am confident in my ability". Show evidence instead of claiming traits.
- BANNED: keyword-list sentences ("Proficient in X, Y, Z, A, B..."), generic praise of the company you cannot support from the JD, invented metrics/dates/availability, markdown of any kind.
- Every sentence must either name a real project/experience or map a real profile skill to a JD requirement. If a sentence does neither, delete it.
- Separate paragraphs with \\n\\n inside the JSON string so the rendered email keeps its line breaks.

Return ONLY valid JSON matching exactly this format:
{
  "subject": "",
  "body": ""
}`;

        const coverLetterPrompt = `You are a senior technical recruiter writing a cover letter for a job application. Write the letter that makes a hiring manager want to interview this candidate: specific evidence, mapped to the JD, in the candidate's own professional voice. Not a rewritten resume, not a template with the company name swapped in.

Job: ${targetRole} at ${jobData.company_name || ''}
Required Skills: ${jdSkills}
Responsibilities: ${jdResp}

Candidate Profile:
${userProfile}

STRUCTURE — 4 paragraphs separated by blank lines (\\n\\n in the JSON string), 300-380 words total:
1. Opening (3-4 sentences): name the exact role and company in the first sentence. Second sentence: your strongest qualification for THIS role in one line (real experience + the JD's top requirement). No "I am writing to express my interest in..." opener.
2. Evidence — experience (5-6 sentences): walk through the candidate's most relevant internship/role. Name the company, each duty mapped to a JD responsibility, and the concrete stack used. Use the exact dates/durations from the profile. Claims stay at the level the profile supports: "built and deployed" is fine, invented percentages are not.
3. Evidence — projects (4-5 sentences): the 1-2 projects closest to this JD. For each: what it is, the key technologies, and one specific thing built (authentication flow, payment integration, real-time messaging, admin dashboard). Mention demos are live only if the profile includes links.
4. Fit and close (3-4 sentences): one sentence connecting your background to a responsibility named in this JD, then a direct close: you would welcome an interview and can discuss the work further. Thank them for their time in one plain sentence.

SIGNATURE BLOCK on its own lines, exactly:
Sincerely,
${user.name}
<phone from profile> | <email from profile>
<portfolio or GitHub from profile, only if present>

RULES:
- Start with "Dear Hiring Manager," on its own line.
- BANNED phrases: "I am writing to express my interest", "perfect fit", "ideal candidate", "team player", "fast learner", "I am confident I can contribute", "innovative culture" or any praise of the company that is not supported by the JD text above. Generic flattery reads as insincere.
- BANNED: invented metrics, percentages, team sizes, dates, durations, or company facts absent from the profile/JD. Never claim the candidate has a skill from the JD list unless it is in the profile.
- Active voice, past tense for completed work. Vary sentence length. No markdown of any kind.
- Every paragraph must contain at least one fact that could only come from this candidate's profile or this JD. If a sentence could be pasted into any application unchanged, rewrite it or delete it.

Return ONLY valid JSON matching exactly this format:
{
  "coverLetter": ""
}`;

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
                aiService.generateJSON(resumePrompt, masterSys, 4096)
                    .then(data => { results.resume = data; })
                    .catch(err => {
                        console.error('Resume generation failed:', err.message);
                        results.resume = null;
                    })
            );
        }
        if (options.email) {
            tasks.push(
                aiService.generateJSON(emailPrompt, masterSys, 1500, { budgetMs: 20000 })
                    .then(data => { results.email = data; })
                    .catch(err => {
                        console.error('Email generation failed:', err.message);
                        results.email = null;
                    })
            );
        }
        if (options.coverLetter) {
            tasks.push(
                aiService.generateJSON(coverLetterPrompt, masterSys, 2500, { budgetMs: 25000 })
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
