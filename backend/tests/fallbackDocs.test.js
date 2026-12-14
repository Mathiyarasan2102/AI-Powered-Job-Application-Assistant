// Unit tests for utils/fallbackDocs.js — deterministic email/cover
// documents used when the AI call fails. They must be complete,
// factual (profile/JD only), and never leak undefined/NaN artifacts.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildFallbackEmail, buildFallbackCoverLetter } = require('../utils/fallbackDocs');

const user = {
    name: 'Mathiyarasan P',
    email: 'mathiarasan.2102@gmail.com',
    phone: '+91-7558105547',
    location: 'Chennai, Tamil Nadu',
    openToRemote: true,
    openToRelocate: false,
    skills: ['React.js', 'Node.js', 'MongoDB'],
    experience: [{
        title: 'MERN Stack Developer Intern',
        company: 'Least Action Company Pvt. Ltd.',
        startDate: 'Oct 2025',
        endDate: 'Jan 2026',
        description: ['Built two production-ready MERN applications', 'Implemented JWT authentication'],
    }],
    projects: [{
        title: 'NovaMart',
        technologies: ['React', 'Redux Toolkit', 'PayPal'],
        description: ['Built a full-stack e-commerce platform with secure checkout'],
    }],
    education: [{ degree: 'B.E. CSE', institution: 'Mother Terasa College', year: '2025', score: '7.5/10' }],
};
const jobData = {
    job_title: 'Full Stack Developer Intern',
    company_name: 'RX SQUARE',
    responsibilities: ['Build and maintain web applications'],
};

test('fallback email: subject format, role/company/matched skills, profile evidence', () => {
    const { subject, body } = buildFallbackEmail(user, jobData, ['React.js', 'Node.js']);
    assert.equal(subject, 'Application for the Full Stack Developer Intern role — Mathiyarasan P');
    assert.match(body, /Dear Hiring Team,/);
    assert.match(body, /Full Stack Developer Intern role at RX SQUARE/);
    assert.match(body, /React\.js, Node\.js/);
    assert.match(body, /MERN Stack Developer Intern/);
    assert.match(body, /Least Action Company Pvt\. Ltd\./);
    assert.match(body, /NovaMart/);
    assert.match(body, /resume is attached/);
});

test('fallback email: openToRelocate=false must not claim relocation', () => {
    const { body } = buildFallbackEmail(user, jobData, []);
    assert.doesNotMatch(body, /relocation/);
    assert.match(body, /remote/);
});

test('fallback cover letter: structure, evidence, sign-off', () => {
    const cover = buildFallbackCoverLetter(user, jobData, ['React.js']);
    assert.match(cover, /^Dear Hiring Manager,/);
    assert.match(cover, /Full Stack Developer Intern role at RX SQUARE/);
    assert.match(cover, /NovaMart/);
    assert.match(cover, /Sincerely,\nMathiyarasan P$/);
    // JD responsibility echoed factually in the fit paragraph
    assert.match(cover, /build and maintain web applications/);
});

test('minimal profile: both documents still complete, no undefined/NaN artifacts', () => {
    const emptyUser = { name: 'A Candidate' };
    const emptyJob = { job_title: 'Software Developer' };
    const { subject, body } = buildFallbackEmail(emptyUser, emptyJob, []);
    const cover = buildFallbackCoverLetter(emptyUser, emptyJob, []);
    assert.equal(subject, 'Application for the Software Developer role — A Candidate');
    for (const doc of [body, cover]) {
        assert.ok(doc.length > 100, 'document should be substantive');
        assert.doesNotMatch(doc, /undefined|NaN|\[object Object\]| at \.|, ,/);
    }
    assert.match(cover, /Dear Hiring Manager,/);
});
