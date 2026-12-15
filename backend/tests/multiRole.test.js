// Unit tests for poster multi-role handling: deterministic role-list
// detection in OCR text, title-implied skills, and title-only scoring.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
    detectRoleList,
    titleImpliedSkills,
    scoreTitleMatch,
    candidateCorpus,
    scoreRoles,
    sameRoleTitle,
} = require('../utils/multiRole');

// Shape of real tesseract output (post sharp preprocessing) for a
// "WE ARE HIRING" poster screenshot: junk glyphs, email sharing a
// line with a role, OCR misspellings (Mechnical, Ul/UX).
const POSTER_OCR = [
    'I» bluCursor® > Bp',
    'WE ARE EE',
    'OPEN POSITIONS:',
    'SEND YOUR RESUME: Ee " a',
    '& Digital Marketing Executive',
    '24 careers@posterco.example & ROS Engineer',
    '&® Mechnical Engineer - Robotics',
    'Apply Now & MERN Stack Engineer',
    '® Ul/UX Designer',
    'www.blucursor.com',
].join('\n');

test('detectRoleList extracts every poster role from OCR text', () => {
    const roles = detectRoleList(POSTER_OCR);
    assert.equal(roles.length, 5);
    assert.ok(roles.includes('Digital Marketing Executive'));
    assert.ok(roles.includes('ROS Engineer'), 'email-prefixed line still yields the role');
    assert.ok(roles.includes('MERN Stack Engineer'));
    assert.ok(roles.includes('UI/UX Designer'), 'Ul/UX OCR confusion fixed');
});

test('detectRoleList returns [] for normal JD text and single-title posters', () => {
    assert.deepEqual(detectRoleList('React Developer at Acme, needs React and CSS, send resume to hr@acme.com'), []);
    assert.deepEqual(detectRoleList('WE ARE HIRING\nReact Developer\nApply Now'), []);
    assert.deepEqual(detectRoleList(''), []);
});

test('titleImpliedSkills derives core skills from stack titles only', () => {
    const mern = titleImpliedSkills('MERN Stack Engineer');
    for (const s of ['MongoDB', 'Express.js', 'React', 'Node.js']) assert.ok(mern.includes(s), s);
    assert.deepEqual(titleImpliedSkills('UI/UX Designer'), ['UI Design', 'UX Design', 'Figma']);
    assert.deepEqual(titleImpliedSkills('Chief Vibes Officer'), []);
});

test('scoreTitleMatch scores title keywords against candidate corpus', () => {
    const devCorpus = 'React Node.js JavaScript Express MongoDB HTML CSS REST APIs Git';
    assert.equal(scoreTitleMatch('MERN Stack Engineer', devCorpus), 100);
    assert.equal(scoreTitleMatch('ROS Engineer', devCorpus), 0);
    assert.equal(scoreTitleMatch('Digital Marketing Executive', devCorpus), 0, 'no SEO false-hit from short-token substrings');
    assert.ok(scoreTitleMatch('Frontend Developer', devCorpus) >= 40);
});

test('scoreRoles compares all poster roles and recommends the best skill match', () => {
    const user = { skills: ['React', 'Node.js', 'MongoDB', 'Express.js'], summary: '', experience: [], projects: [] };
    const scored = scoreRoles(
        ['Digital Marketing Executive', 'ROS Engineer', 'MERN Stack Engineer', 'UI/UX Designer'],
        candidateCorpus(user)
    );
    const recommended = scored.filter((r) => r.recommended);
    assert.equal(recommended.length, 1, 'exactly one recommendation');
    assert.equal(recommended[0].title, 'MERN Stack Engineer');
    assert.equal(recommended[0].match_score, 100);
    assert.ok(scored.every((r) => typeof r.match_score === 'number' && Array.isArray(r.skills_required)));
});

test('scoreRoles recommends nothing when no role matches the profile', () => {
    const scored = scoreRoles(['ROS Engineer', 'Digital Marketing Executive'], candidateCorpus({ skills: [], summary: '' }));
    assert.ok(scored.every((r) => !r.recommended && r.match_score === 0));
});

test('sameRoleTitle dedupes AI titles against OCR detector titles', () => {
    assert.ok(sameRoleTitle('UI/UX Designer', 'Ul/UX Designer'));
    assert.ok(sameRoleTitle('Mechanical Engineer - Robotics', 'Mechnical Engineer - Robotics'));
    assert.ok(!sameRoleTitle('ROS Engineer', 'MERN Stack Engineer'));
});
