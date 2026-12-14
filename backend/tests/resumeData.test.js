// Unit tests for utils/resumeData.js — the deterministic merge that
// guarantees a complete resume even when the AI returns partial,
// truncated, or unusable JSON (the ": [:" broken-skills bug).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
    normalizeSkills,
    normalizeResumeData,
    buildResumeFilename,
} = require('../utils/resumeData');

const profile = {
    summary: 'MERN developer with internship experience building production-ready web apps.',
    skills: ['JavaScript', 'React.js', 'Node.js', 'MongoDB'],
    experience: [{
        title: 'MERN Stack Developer Intern',
        company: 'Least Action Company Pvt. Ltd.',
        location: 'Remote',
        startDate: 'Oct 2025',
        endDate: 'Jan 2026',
        description: ['Built and deployed two MERN applications'],
    }],
    projects: [{
        title: 'NovaMart',
        technologies: ['React.js', 'Node.js'],
        description: ['Built an e-commerce platform'],
        github: 'github.com/x/novamart',
        demo: '',
    }],
    education: [{
        degree: 'B.E. in CSE', institution: 'Mother Terasa College', year: '2022-2025', score: 'CGPA: 7.5/10',
    }],
    certifications: ['Full Stack Web Development with MERN Stack'],
};

test('normalizeSkills: empty category from truncated AI JSON becomes Technical Skills, empties dropped', () => {
    const out = normalizeSkills({ '': ['React.js', ''], 'Backend': [] }, []);
    assert.deepEqual(out, { 'Technical Skills': ['React.js'] });
});

test('normalizeSkills: flat array and string shapes normalize to a category object', () => {
    assert.deepEqual(normalizeSkills(['React.js', 'Node.js'], []), { 'Technical Skills': ['React.js', 'Node.js'] });
    assert.deepEqual(normalizeSkills('React.js, Node.js', []), { 'Technical Skills': ['React.js', 'Node.js'] });
});

test('normalizeSkills: profile skills dropped by the AI are merged back', () => {
    const out = normalizeSkills({ Frontend: ['React.js'] }, profile.skills);
    const all = Object.values(out).flat();
    assert.ok(all.includes('React.js'));
    assert.ok(all.includes('MongoDB'));
});

test('normalizeSkills: nothing anywhere -> null (template omits section instead of rendering empty)', () => {
    assert.equal(normalizeSkills(null, []), null);
    assert.equal(normalizeSkills({ '': [] }, []), null);
});

test('normalizeResumeData: null AI output (generation failed) still yields a complete profile resume', () => {
    const out = normalizeResumeData(null, profile, 'Full Stack Developer Intern');
    assert.ok(out.summary.length >= 30);
    assert.equal(out.experience.length, 1);
    assert.equal(out.experience[0].company, 'Least Action Company Pvt. Ltd.');
    assert.equal(out.projects.length, 1);
    assert.equal(out.education.length, 1);
    assert.deepEqual(out.certifications, ['Full Stack Web Development with MERN Stack']);
    assert.ok(Object.values(out.skills).flat().includes('MongoDB'));
});

test('normalizeResumeData: sections dropped by truncated AI JSON are restored from profile, present ones kept', () => {
    const partial = {
        summary: 'Full Stack Developer Intern skilled in React.js, Node.js and MongoDB with production deployment experience on Vercel.',
        skills: { '': ['React.js', ''] },
        experience: [],
        projects: [{ title: 'NovaMart', technologies: ['React.js'], description: ['Rewritten bullet'], github: '', demo: '' }],
        education: [],
        certifications: [],
    };
    const out = normalizeResumeData(partial, profile, 'Full Stack Developer Intern');
    assert.equal(out.summary, partial.summary);
    assert.equal(out.experience.length, 1, 'dropped experience restored');
    assert.equal(out.education.length, 1, 'dropped education restored');
    assert.equal(out.projects[0].description[0], 'Rewritten bullet', 'AI wording kept where present');
    assert.ok(Object.keys(out.skills).every((k) => k.trim().length > 0));
});

test('normalizeResumeData: string description becomes a one-item bullet list', () => {
    const out = normalizeResumeData({
        summary: 'x'.repeat(40),
        experience: [{ title: 'Dev', company: 'Acme', description: 'Built things' }],
    }, {}, 'Developer');
    assert.deepEqual(out.experience[0].description, ['Built things']);
});

test('buildResumeFilename: USER_NAME_ROLE_COMPANY_NAME.pdf', () => {
    assert.equal(
        buildResumeFilename('Mathiyarasan P', 'Full Stack Developer Intern', 'RX SQUARE'),
        'Mathiyarasan_P_Full_Stack_Developer_Intern_RX_SQUARE.pdf'
    );
});

test('buildResumeFilename: missing company/name degrade gracefully, punctuation slugified', () => {
    assert.equal(buildResumeFilename('Mathiyarasan P.', 'React Developer', ''), 'Mathiyarasan_P_React_Developer.pdf');
    assert.equal(buildResumeFilename('', '', ''), 'Resume.pdf');
    assert.equal(buildResumeFilename('A/B Tested', 'Node.js Dev', 'Co & Sons'), 'A_B_Tested_Node_js_Dev_Co_Sons.pdf');
});
