// API integration tests: real server + in-memory MongoDB, with AI / OCR /
// PDF-generation services replaced by deterministic fakes (seeded into
// require.cache before the server loads its routes). PDF *extraction*
// (pdfService/pdf-parse) is real, against a synthetic minimal PDF.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-key';
process.env.CLIENT_URL = 'http://localhost:5173';
process.env.AI_PROVIDER = 'openrouter';
process.env.PORT = '0';

// ─── Fakes ───────────────────────────────────────────────────
const state = { jsonError: false, textError: false };

function fakeResumeJson() {
    return {
        summary: 'Fake summary',
        skills: { Languages: ['JavaScript'] },
        experience: [{ title: 'Dev', company: 'X', location: '', startDate: '2020', endDate: '2022', description: ['Built things'] }],
        projects: [],
        education: [{ degree: 'B.Tech', institution: 'Uni', year: '2020', score: '' }],
        certifications: [],
    };
}

const fakeAi = {
    async generateJSON(prompt) {
        if (state.jsonError) throw new Error('provider exploded SECRETLEAK');
        if (prompt.includes('Extract the following resume text')) {
            return { skills: ['JavaScript', 'Node.js'], experience: [], projects: [], education: [], certifications: [], summary: 'Extracted summary', phone: '999' };
        }
        if (prompt.includes('Extract details from this job description')) {
            // Multi-role poster: compliant model returns open_positions.
            if (prompt.includes('poster-ai-ok')) {
                return {
                    job_title: '', company_name: 'bluCursor', skills_required: [], responsibilities: [], hr_email: '',
                    open_positions: ['Digital Marketing Executive', 'ROS Engineer', 'Mechanical Engineer - Robotics', 'MERN Stack Engineer', 'UI/UX Designer'],
                };
            }
            // Collapsed model: returns one title, no open_positions —
            // server-side detector must still expand the poster.
            if (prompt.includes('poster-collapse')) {
                return { job_title: 'Digital Marketing Executive', company_name: 'bluCursor', skills_required: [], responsibilities: [], hr_email: '' };
            }
            // Model returns no title at all — server must recover one
            // from the raw text or answer a clear 400, never pass an
            // empty job_title downstream ("Invalid job data").
            if (prompt.includes('poster-no-title')) {
                return { job_title: '', company_name: 'bluCursor', skills_required: [], responsibilities: [], hr_email: '' };
            }
            // JD containing the fallback address simulates the model
            // missing the email — server regex scan must still find it.
            const hr_email = prompt.includes('fallback-hr@example.com') ? '' : 'hr@acme.com';
            return { job_title: 'React Developer', company_name: 'Acme', skills_required: ['React', 'JavaScript', 'CSS'], responsibilities: ['Build UI'], hr_email };
        }
        if (prompt.includes('AI Resume Engine')) return fakeResumeJson();
        if (prompt.includes('cold email')) {
            if (state.textError) throw new Error('text provider SECRETLEAK');
            return { subject: 'Application for React Developer', body: 'Hello, please consider my application.' };
        }
        if (prompt.includes('cover letter')) {
            if (state.textError) throw new Error('text provider SECRETLEAK');
            return { coverLetter: 'Dear hiring team, I would like to apply.' };
        }
        if (prompt.includes('skill matcher')) {
            // Collapsed poster: model emits ONE job for a 5-role source.
            if (prompt.includes('poster-collapse')) {
                return { jobs: [{ index: 0, job_title: 'Digital Marketing Executive', company_name: 'bluCursor', hr_email: '', skills_required: [], match_score: 10, matched: false, reason: 'collapsed' }] };
            }
            // Poster with a single title-less entry: expansion must
            // replace it with per-role jobs, never surface '' titles.
            if (prompt.includes('poster-empty-title')) {
                return { jobs: [{ index: 0, job_title: '', company_name: 'bluCursor', hr_email: '', skills_required: [], match_score: 0, matched: false, reason: 'empty' }] };
            }
            // Compliant poster: one entry per position, shared index.
            if (prompt.includes('poster-ai-ok')) {
                const titles = ['Digital Marketing Executive', 'ROS Engineer', 'Mechanical Engineer - Robotics', 'MERN Stack Engineer', 'UI/UX Designer'];
                return {
                    jobs: titles.map((job_title, i) => ({
                        index: 0, job_title, company_name: 'bluCursor', hr_email: '',
                        skills_required: i === 3 ? ['MongoDB', 'Express.js', 'React', 'Node.js'] : [],
                        match_score: i === 3 ? 90 : 10, matched: i === 3, reason: 'poster role',
                    })),
                };
            }
            const n = (prompt.match(/--- JD #/g) || []).length;
            const jobs = Array.from({ length: n }, (_, i) => ({
                index: i, job_title: 'React Developer', company_name: 'Acme', hr_email: 'hr@acme.com',
                skills_required: ['React'],
                match_score: 90, matched: true, reason: 'ok',
            }));
            return { jobs };
        }
        throw new Error('unexpected prompt');
    },
    async generateText(prompt) {
        if (state.textError) throw new Error('text provider SECRETLEAK');
        if (prompt.includes('cold email')) return 'Hello, please consider my application.';
        if (prompt.includes('cover letter')) return 'Dear hiring team, I would like to apply.';
        return 'text';
    },
};

const fakeOcr = {
    async extractTextFromImage(filePath) {
        const content = fs.readFileSync(filePath, 'utf8');
        if (content.includes('ocr-error')) throw new Error('ocrSECRETLEAK');
        return 'OCR extracted JD text React Developer Acme';
    },
};

const fakePdfGen = {
    async generatePdf(data, username, jobrole, company) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdfgen-test-'));
        const filename = `${username}_${jobrole}_${company}_fake.pdf`.replace(/[^a-zA-Z0-9._-]/g, '_');
        const pdfPath = path.join(dir, filename);
        fs.writeFileSync(pdfPath, '%PDF-1.4 fake pdf bytes');
        return { pdfPath, filename };
    },
    validateResumeData(d) {
        const valid = !!d && typeof d === 'object' && !!d.name;
        return { valid, errors: valid ? [] : ['name required'] };
    },
};

function seedCache(resolved, exportsObj) {
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: exportsObj };
}
seedCache(require.resolve('../services/aiService'), fakeAi);
seedCache(require.resolve('../services/ocrService'), fakeOcr);
seedCache(require.resolve('../services/pdfGenerator'), fakePdfGen);

// ─── Synthetic minimal PDF with extractable text ─────────────
function makePdf(text) {
    const esc = text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
    const stream = `BT /F1 12 Tf 72 720 Td (${esc}) Tj ET`;
    const objs = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
        `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ];
    let pdf = '%PDF-1.4\n';
    const offsets = [];
    objs.forEach((o, i) => { offsets[i] = pdf.length; pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
    const xref = pdf.length;
    pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
    offsets.forEach((off) => { pdf += String(off).padStart(10, '0') + ' 00000 n \n'; });
    pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
    return Buffer.from(pdf, 'latin1');
}

// ─── Server lifecycle ────────────────────────────────────────
let mongod;
let server;
let base;

before(async () => {
    const { MongoMemoryServer } = require('mongodb-memory-server');
    mongod = await MongoMemoryServer.create();
    process.env.MONGODB_URI = mongod.getUri('resuforge-test');

    const app = require('../server');
    server = app.server;
    assert.ok(server, 'server handle not exported by server.js');
    base = `http://127.0.0.1:${server.address().port}`;

    for (let i = 0; i < 150; i++) {
        try {
            const r = await fetch(`${base}/api/health`);
            const j = await r.json();
            if (j.db === 'connected') return;
        } catch { /* not up yet */ }
        await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error('server DB never connected');
}, { timeout: 300000 });

after(async () => {
    if (server) {
        // fetch (undici) keep-alive sockets would otherwise block close().
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
        await new Promise((r) => server.close(r));
    }
    const mongoose = require('mongoose');
    await mongoose.disconnect();
    if (mongod) await mongod.stop();
});

// ─── HTTP helpers ────────────────────────────────────────────
async function parseJson(res) {
    const t = await res.text();
    let j;
    try { j = JSON.parse(t); } catch { j = { raw: t }; }
    return { status: res.status, body: j, raw: t, headers: res.headers };
}

async function jpost(url, body, token) {
    const res = await fetch(base + url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(body),
    });
    return parseJson(res);
}

async function jget(url, token) {
    const res = await fetch(base + url, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    return parseJson(res);
}

async function jdel(url, token) {
    const res = await fetch(base + url, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
    return parseJson(res);
}

async function upload(url, field, blob, filename, token, extra = {}) {
    const fd = new FormData();
    for (const [k, v] of Object.entries(extra)) fd.append(k, v);
    if (blob) fd.append(field, blob, filename);
    const res = await fetch(base + url, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: fd,
    });
    return parseJson(res);
}

const uniqueEmail = () => `user-${crypto.randomUUID()}@example.com`;

async function makeUser() {
    const email = uniqueEmail();
    const r = await jpost('/api/auth/register', { name: 'Test User', email, password: 'password123' });
    assert.equal(r.status, 201, `makeUser register failed: ${r.raw}`);
    return { token: r.body.token, id: r.body.user._id, email };
}

// Hiring-poster text as OCR produces it (junk glyphs, email sharing a
// line with a role). Marker word selects the fake-AI poster branch.
const posterText = (marker) => [
    `${marker} bluCursor`, 'WE ARE HIRING', 'OPEN POSITIONS:',
    '& Digital Marketing Executive',
    'careers@posterco.example & ROS Engineer',
    '& Mechanical Engineer - Robotics',
    'Apply Now & MERN Stack Engineer',
    '& UI/UX Designer',
    'www.blucursor.com',
].join('\n');
const POSTER_TITLES = ['Digital Marketing Executive', 'ROS Engineer', 'Mechanical Engineer - Robotics', 'MERN Stack Engineer', 'UI/UX Designer'];

const JOB_DATA = {
    job_title: 'React Developer',
    company_name: 'Acme',
    skills_required: ['React', 'JavaScript', 'CSS'],
    responsibilities: ['Build UI'],
};

async function generateApplication(token, options = { resume: true, email: true, coverLetter: true }) {
    return jpost('/api/job/generate-application', { jobData: JOB_DATA, options }, token);
}

// ─── Tests ───────────────────────────────────────────────────
test('health reports connected DB', async () => {
    const r = await jget('/api/health');
    assert.equal(r.status, 200);
    assert.equal(r.body.db, 'connected');
});

test('register success normalizes email and returns token', async () => {
    const email = uniqueEmail();
    const r = await jpost('/api/auth/register', { name: 'Alice', email: ` ${email.toUpperCase()} `, password: 'password123' });
    assert.equal(r.status, 201);
    assert.equal(r.body.user.email, email);
    assert.ok(r.body.token);
    assert.equal(r.body.user.password, undefined);
});

test('register duplicate email (different case) → 400', async () => {
    const email = uniqueEmail();
    const first = await jpost('/api/auth/register', { name: 'Bob', email, password: 'password123' });
    assert.equal(first.status, 201);
    const dup = await jpost('/api/auth/register', { name: 'Bob2', email: email.toUpperCase(), password: 'password123' });
    assert.equal(dup.status, 400);
    assert.match(dup.body.message, /already exists/i);
});

test('register validation: short password / bad email / missing name → 400', async () => {
    const short = await jpost('/api/auth/register', { name: 'X', email: 'a@b.co', password: 'short' });
    assert.equal(short.status, 400);
    const badEmail = await jpost('/api/auth/register', { name: 'X', email: 'not-an-email', password: 'password123' });
    assert.equal(badEmail.status, 400);
    const noName = await jpost('/api/auth/register', { email: 'a@b.co', password: 'password123' });
    assert.equal(noName.status, 400);
});

test('login wrong password / unknown email → 400, correct (mixed case) → 200', async () => {
    const { email } = await makeUser();
    const wrong = await jpost('/api/auth/login', { email, password: 'wrongpass99' });
    assert.equal(wrong.status, 400);
    assert.match(wrong.body.message, /Invalid credentials/);
    const unknown = await jpost('/api/auth/login', { email: uniqueEmail(), password: 'password123' });
    assert.equal(unknown.status, 400);
    const ok = await jpost('/api/auth/login', { email: email.toUpperCase(), password: 'password123' });
    assert.equal(ok.status, 200);
    assert.ok(ok.body.token);
});

test('/auth/me: no token, bad token, expired token → 401; valid → 200 without password', async () => {
    const { token, id, email } = await makeUser();
    const noTok = await jget('/api/auth/me');
    assert.equal(noTok.status, 401);
    const bad = await jget('/api/auth/me', 'garbage-token');
    assert.equal(bad.status, 401);
    const expired = jwt.sign({ id, exp: Math.floor(Date.now() / 1000) - 60 }, 'test-secret-key');
    const exp = await jget('/api/auth/me', expired);
    assert.equal(exp.status, 401);
    const ok = await jget('/api/auth/me', token);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.user.email, email);
    assert.equal(ok.body.user.password, undefined);
});

test('upload-resume valid PDF → 200 and profile updated', async () => {
    const { token } = await makeUser();
    const pdf = makePdf('Jane Doe Software Engineer skilled in React Node MongoDB with three years experience building web applications and APIs.');
    const r = await upload('/api/user/upload-resume', 'resume', new Blob([pdf], { type: 'application/pdf' }), 'resume.pdf', token);
    assert.equal(r.status, 200, r.raw);
    assert.ok(r.body.extractedData.skills.includes('JavaScript'));
    assert.ok(r.body.user.skills.includes('Node.js'));
});

test('upload-resume fake PDF magic → 400', async () => {
    const { token } = await makeUser();
    const r = await upload('/api/user/upload-resume', 'resume', new Blob(['NOTPDF this is plain text pretending'], { type: 'application/pdf' }), 'fake.pdf', token);
    assert.equal(r.status, 400);
    assert.match(r.body.message, /not a valid PDF/);
});

test('upload-resume PDF with generic browser mime (octet-stream) → 200 (content checked by signature)', async () => {
    const { token } = await makeUser();
    const pdf = makePdf('Jane Doe Software Engineer skilled in React Node MongoDB with three years experience building web applications and APIs.');
    const r = await upload('/api/user/upload-resume', 'resume', new Blob([pdf], { type: 'application/octet-stream' }), 'resume.pdf', token);
    assert.equal(r.status, 200, r.raw);
});

test('upload-resume wrong type → 400; no file → 400; no auth → 401', async () => {
    const { token } = await makeUser();
    const wrong = await upload('/api/user/upload-resume', 'resume', new Blob(['hello'], { type: 'text/plain' }), 'notes.txt', token);
    assert.equal(wrong.status, 400);
    const none = await upload('/api/user/upload-resume', 'resume', null, null, token);
    assert.equal(none.status, 400);
    assert.match(none.body.message, /No file uploaded/);
    const pdf = makePdf('Jane Doe Software Engineer skilled in React Node MongoDB with experience.');
    const noAuth = await upload('/api/user/upload-resume', 'resume', new Blob([pdf], { type: 'application/pdf' }), 'resume.pdf', null);
    assert.equal(noAuth.status, 401);
});

test('upload-resume oversized → 400 File too large', async () => {
    const { token } = await makeUser();
    const big = Buffer.alloc(4_500_000, 0x25); // "%" * 4.5MB > 4MB limit
    const r = await upload('/api/user/upload-resume', 'resume', new Blob([big], { type: 'application/pdf' }), 'big.pdf', token);
    assert.equal(r.status, 400);
    assert.match(r.body.message, /too large/i);
});

test('parse-job text → 200 jobData', async () => {
    const { token } = await makeUser();
    const r = await upload('/api/job/parse-job', 'jobImage', null, null, token, { jobText: 'React Developer at Acme, needs React and CSS' });
    assert.equal(r.status, 200, r.raw);
    assert.equal(r.body.jobData.job_title, 'React Developer');
    assert.equal(r.body.jobData.hr_email, 'hr@acme.com', 'AI-extracted HR email passed through');
});

test('parse-job HR email regex fallback when AI returns empty', async () => {
    const { token } = await makeUser();
    const r = await upload('/api/job/parse-job', 'jobImage', null, null, token, { jobText: 'React Developer at Acme, send resume to fallback-hr@example.com' });
    assert.equal(r.status, 200, r.raw);
    assert.equal(r.body.jobData.hr_email, 'fallback-hr@example.com');
});

test('parse-job image (OCR ok) → 200', async () => {
    const { token } = await makeUser();
    const r = await upload('/api/job/parse-job', 'jobImage', new Blob(['fake png bytes ocr-ok'], { type: 'image/png' }), 'job.png', token);
    assert.equal(r.status, 200, r.raw);
    assert.equal(r.body.jobData.job_title, 'React Developer');
});

test('parse-job OCR error → 400 generic, no leak', async () => {
    const { token } = await makeUser();
    const r = await upload('/api/job/parse-job', 'jobImage', new Blob(['ocr-error bytes'], { type: 'image/png' }), 'job.png', token);
    assert.equal(r.status, 400);
    assert.ok(!r.raw.includes('SECRETLEAK'));
});

test('parse-job empty → 400; provider error → 500 generic, no leak', async () => {
    const { token } = await makeUser();
    const empty = await upload('/api/job/parse-job', 'jobImage', null, null, token);
    assert.equal(empty.status, 400);
    state.jsonError = true;
    try {
        const r = await upload('/api/job/parse-job', 'jobImage', null, null, token, { jobText: 'some jd text here' });
        assert.equal(r.status, 500);
        assert.equal(r.body.message, 'Failed to parse job');
        assert.ok(!r.raw.includes('SECRETLEAK'));
    } finally { state.jsonError = false; }
});

test('batch-match with jdTexts → 200 counts; empty → 400', async () => {
    const { token } = await makeUser();
    const ok = await upload('/api/job/batch-match', 'jobImages', null, null, token, { jdTexts: JSON.stringify(['jd one', 'jd two']) });
    assert.equal(ok.status, 200, ok.raw);
    assert.equal(ok.body.total, 2);
    assert.equal(ok.body.matchedCount, 2);
    assert.equal(ok.body.matched[0].hr_email, 'hr@acme.com', 'batch jobs carry hr_email');
    const empty = await upload('/api/job/batch-match', 'jobImages', null, null, token);
    assert.equal(empty.status, 400);
});

test('parse-job multi-role poster → open_positions, title-implied skills, HR email from poster', async () => {
    const { token } = await makeUser();
    const r = await upload('/api/job/parse-job', 'jobImage', null, null, token, { jobText: posterText('poster-ai-ok') });
    assert.equal(r.status, 200, r.raw);
    assert.equal(r.body.jobData.job_title, '', 'no single title for a multi-role poster');
    assert.deepEqual(r.body.jobData.open_positions.map((p) => p.title), POSTER_TITLES);
    assert.ok(r.body.jobData.open_positions.every((p) => typeof p.match_score === 'number'), 'each role scored vs candidate skills');
    const mern = r.body.jobData.open_positions.find((p) => p.title === 'MERN Stack Engineer');
    assert.ok(mern.skills_required.includes('React') && mern.skills_required.includes('Node.js'), 'title-implied skills filled');
    assert.equal(r.body.jobData.hr_email, 'careers@posterco.example', 'regex fallback finds poster email');
});

test('parse-job poster collapsed by AI → detector still expands roles', async () => {
    const { token } = await makeUser();
    const r = await upload('/api/job/parse-job', 'jobImage', null, null, token, { jobText: posterText('poster-collapse') });
    assert.equal(r.status, 200, r.raw);
    assert.equal(r.body.jobData.job_title, '');
    assert.deepEqual(r.body.jobData.open_positions.map((p) => p.title), POSTER_TITLES);
});

test('parse-job AI empty title → recovered from raw poster text', async () => {
    const { token } = await makeUser();
    const single = ['bluCursor poster-no-title', 'WE ARE HIRING', '& MERN Stack Engineer', 'Apply Now'].join('\n');
    const r = await upload('/api/job/parse-job', 'jobImage', null, null, token, { jobText: single });
    assert.equal(r.status, 200, r.raw);
    assert.equal(r.body.jobData.job_title, 'MERN Stack Engineer');
    assert.ok(r.body.jobData.skills_required.includes('React'), 'title-implied skills filled');
});

test('parse-job no title anywhere → clear 400, not downstream Invalid job data', async () => {
    const { token } = await makeUser();
    const r = await upload('/api/job/parse-job', 'jobImage', null, null, token, { jobText: 'some text with a poster-no-title marker but no role list' });
    assert.equal(r.status, 400);
    assert.match(r.body.message, /Could not find a job title/);
});

test('batch-match multi-role poster → one job per role, unique job_ids, shared HR email', async () => {
    const { token } = await makeUser();
    const r = await upload('/api/job/batch-match', 'jobImages', null, null, token, { jdTexts: JSON.stringify([posterText('poster-ai-ok')]) });
    assert.equal(r.status, 200, r.raw);
    assert.equal(r.body.total, 5);
    const all = [...r.body.matched, ...r.body.skipped];
    assert.deepEqual([...all.map((j) => j.job_title)].sort(), [...POSTER_TITLES].sort());
    assert.equal(new Set(all.map((j) => j.job_id)).size, 5, 'job_id unique per role despite shared source index');
    assert.ok(all.every((j) => j.hr_email === 'careers@posterco.example'));
    assert.equal(r.body.matchedCount, 1);
    assert.equal(r.body.matched[0].job_title, 'MERN Stack Engineer');
});

test('batch-match poster collapsed by AI → server expands missing roles', async () => {
    const { token } = await makeUser();
    const r = await upload('/api/job/batch-match', 'jobImages', null, null, token, { jdTexts: JSON.stringify([posterText('poster-collapse')]) });
    assert.equal(r.status, 200, r.raw);
    assert.equal(r.body.total, 5, 'deterministic expansion reaches 5 roles');
    const all = [...r.body.matched, ...r.body.skipped];
    assert.equal(new Set(all.map((j) => j.job_title)).size, 5, 'no duplicate titles');
    assert.equal(new Set(all.map((j) => j.job_id)).size, 5);
    assert.ok(all.every((j) => j.hr_email === 'careers@posterco.example'), 'expanded roles inherit resolved HR email');
    const mern = all.find((j) => j.job_title === 'MERN Stack Engineer');
    assert.ok(mern.skills_required.includes('React'), 'expanded role gets title-implied skills');
});

test('batch-match poster title-less AI entry → expanded roles only, no empty titles', async () => {
    const { token } = await makeUser();
    const r = await upload('/api/job/batch-match', 'jobImages', null, null, token, { jdTexts: JSON.stringify([posterText('poster-empty-title')]) });
    assert.equal(r.status, 200, r.raw);
    assert.equal(r.body.total, 5);
    const all = [...r.body.matched, ...r.body.skipped];
    assert.ok(all.every((j) => String(j.job_title || '').trim()), 'no title-less jobs surface');
    assert.deepEqual([...all.map((j) => j.job_title)].sort(), [...POSTER_TITLES].sort());
});

test('generate-application success → resume pdfUrl email coverLetter', async () => {
    const { token } = await makeUser();
    const r = await generateApplication(token);
    assert.equal(r.status, 200, r.raw);
    assert.ok(r.body.resume._id);
    assert.equal(r.body.pdfUrl, `/job/pdf/${r.body.resume._id}`);
    assert.match(r.body.email.subject, /React Developer/);
    assert.ok(typeof r.body.coverLetter === 'string' && r.body.coverLetter.length > 0);
});

test('generate-application AI text failure → still 200, email/cover deterministic fallbacks, resume saved', async () => {
    const { token } = await makeUser();
    state.textError = true;
    try {
        const r = await generateApplication(token);
        assert.equal(r.status, 200, r.raw);
        // Requested pieces are never null anymore: deterministic
        // profile documents replace the failed AI output.
        assert.ok(r.body.email && typeof r.body.email.body === 'string' && r.body.email.body.length > 0);
        assert.match(r.body.email.subject, /React Developer/);
        assert.ok(typeof r.body.coverLetter === 'string' && r.body.coverLetter.length > 0);
        assert.ok(r.body.fallbacksUsed.includes('email'), 'email flagged as fallback');
        assert.ok(r.body.fallbacksUsed.includes('coverLetter'), 'cover letter flagged as fallback');
        assert.ok(!r.body.fallbacksUsed.includes('resume'), 'resume came from AI, not flagged');
        assert.ok(r.body.resume._id);
    } finally { state.textError = false; }
});

test('generate-application invalid jobData → 400', async () => {
    const { token } = await makeUser();
    const r = await jpost('/api/job/generate-application', { jobData: {} }, token);
    assert.equal(r.status, 400);
    assert.match(r.body.message, /Invalid job data/);
});

test('history empty → []; after generate lists resume', async () => {
    const { token } = await makeUser();
    const empty = await jget('/api/job/history', token);
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.body.resumes, []);
    const gen = await generateApplication(token);
    const id = gen.body.resume._id;
    const list = await jget('/api/job/history', token);
    assert.equal(list.body.resumes.length, 1);
    assert.equal(list.body.resumes[0].jobTitle, 'React Developer');
    assert.equal(list.body.resumes[0]._id, id);
});

test('cross-user access → 404 for delete/pdf/regenerate; owner record intact', async () => {
    const a = await makeUser();
    const b = await makeUser();
    const gen = await generateApplication(a.token);
    const id = gen.body.resume._id;

    assert.equal((await jdel(`/api/job/resume/${id}`, b.token)).status, 404);
    assert.equal((await jget(`/api/job/pdf/${id}`, b.token)).status, 404);
    assert.equal((await jpost(`/api/job/regenerate-pdf/${id}`, {}, b.token)).status, 404);

    const still = await jget('/api/job/history', a.token);
    assert.equal(still.status, 200);
    assert.equal(still.body.resumes.length, 1);
    assert.equal(still.body.resumes[0]._id, id);
});

test('invalid ObjectId → 404 not 500 (delete/pdf)', async () => {
    const { token } = await makeUser();
    assert.equal((await jdel('/api/job/resume/abc', token)).status, 404);
    assert.equal((await jget('/api/job/pdf/abc', token)).status, 404);
    assert.equal((await jpost('/api/job/regenerate-pdf/abc', {}, token)).status, 404);
});

test('PDF download own → 200 %PDF- bytes', async () => {
    const { token } = await makeUser();
    const gen = await generateApplication(token);
    const id = gen.body.resume._id;
    const res = await fetch(`${base}/api/job/pdf/${id}`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(res.status, 200);
    const buf = Buffer.from(await res.arrayBuffer());
    assert.equal(buf.subarray(0, 5).toString(), '%PDF-');
});

test('regenerate-pdf own → 200 pdfUrl', async () => {
    const { token } = await makeUser();
    const gen = await generateApplication(token);
    const id = gen.body.resume._id;
    const r = await jpost(`/api/job/regenerate-pdf/${id}`, {}, token);
    assert.equal(r.status, 200, r.raw);
    assert.equal(r.body.pdfUrl, `/job/pdf/${id}`);
});

test('delete own → 200 and history empty', async () => {
    const { token } = await makeUser();
    const gen = await generateApplication(token);
    const id = gen.body.resume._id;
    const del = await jdel(`/api/job/resume/${id}`, token);
    assert.equal(del.status, 200);
    const list = await jget('/api/job/history', token);
    assert.deepEqual(list.body.resumes, []);
});
