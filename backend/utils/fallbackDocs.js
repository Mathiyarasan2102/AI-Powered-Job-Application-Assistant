// ─── Deterministic email / cover-letter fallbacks ──────────
// When an AI call fails (timeout, rate limit, provider down) the
// resume already survives: normalizeResumeData rebuilds it from the
// profile. Email and cover letter previously became null and simply
// vanished from the preview. These builders construct both documents
// from profile facts + JD-matched skills only — the same no-fabrication
// rule as the prompts — so a requested piece is never missing. The
// route flags fallback-generated pieces (fallbacksUsed) so the UI can
// offer a one-click AI regeneration from the preview.
const { cleanString, cleanStringList } = require('./resumeData');

function firstEntry(list) {
    return Array.isArray(list) ? list.find(e => e && typeof e === 'object') : null;
}

function dateRange(entry) {
    const start = cleanString(entry?.startDate);
    const end = cleanString(entry?.endDate);
    if (start && end) return ` (${start} – ${end})`;
    if (start || end) return ` (${start || end})`;
    return '';
}

// Profile bullets are fragments ("Built two MERN apps…") — as
// standalone sentences they read fine and stay factual.
function bulletSentence(bullet) {
    const text = cleanString(bullet).replace(/\.*$/, '');
    if (!text) return '';
    return text.charAt(0).toUpperCase() + text.slice(1) + '.';
}

function atCompany(company) {
    const c = cleanString(company);
    return c ? ` at ${c}` : '';
}

function skillListSentence(skills) {
    const list = cleanStringList(skills).slice(0, 8);
    return list.length > 0 ? `My technical skills include ${list.join(', ')}.` : '';
}

function strongestMatchSentence(user, matchedKeywords) {
    const matched = cleanStringList(matchedKeywords).slice(0, 3);
    if (matched.length > 0) {
        return `My experience with ${matched.join(', ')} aligns directly with what this role requires.`;
    }
    const project = firstEntry(user.projects);
    const title = cleanString(project?.title);
    if (title) return `My work on ${title} is directly relevant to this role.`;
    return 'My background aligns well with the requirements of this role.';
}

function experienceEvidence(user) {
    const exp = firstEntry(user.experience);
    const title = cleanString(exp?.title);
    const company = cleanString(exp?.company);
    if (!title && !company) return '';
    const sentences = [];
    const lead = `As ${title || 'a developer'}${atCompany(company)}${dateRange(exp)}, I worked on the following:`;
    sentences.push(lead);
    for (const bullet of cleanStringList(exp.description).slice(0, 2)) {
        const s = bulletSentence(bullet);
        if (s) sentences.push(s);
    }
    return sentences.join(' ');
}

function projectEvidence(user) {
    const project = firstEntry(user.projects);
    const title = cleanString(project?.title);
    if (!title) return '';
    const tech = cleanStringList(project.technologies).slice(0, 4);
    const sentences = [
        `I also built ${title}${tech.length > 0 ? ` using ${tech.join(', ')}` : ''}.`,
    ];
    for (const bullet of cleanStringList(project.description).slice(0, 2)) {
        const s = bulletSentence(bullet);
        if (s) sentences.push(s);
    }
    return sentences.join(' ');
}

function availabilitySentence(user) {
    const parts = [];
    const location = cleanString(user.location);
    if (location) parts.push(`based in ${location}`);
    if (user.openToRemote) parts.push('open to remote roles');
    if (user.openToRelocate) parts.push('open to relocation');
    return parts.length > 0 ? `I am ${parts.join(' and ')}, and available to discuss start dates.` : '';
}

function buildFallbackEmail(user = {}, jobData = {}, matchedKeywords = []) {
    const role = cleanString(jobData.job_title) || 'Software Developer';
    const name = cleanString(user.name);

    const paragraphs = [
        'Dear Hiring Team,',
        `I am applying for the ${role} role${atCompany(jobData.company_name)}. ${strongestMatchSentence(user, matchedKeywords)}`,
    ];

    const evidence = [experienceEvidence(user), projectEvidence(user), skillListSentence(user.skills)]
        .filter(Boolean)
        .join(' ');
    if (evidence) paragraphs.push(evidence);

    const closing = [
        availabilitySentence(user),
        'My resume is attached for your review. I would welcome the opportunity to discuss how my experience can contribute to your team.',
    ].filter(Boolean).join(' ');
    paragraphs.push(closing);

    return {
        subject: `Application for the ${role} role — ${name}`,
        body: paragraphs.join('\n\n'),
    };
}

function buildFallbackCoverLetter(user = {}, jobData = {}, matchedKeywords = []) {
    const role = cleanString(jobData.job_title) || 'Software Developer';
    const name = cleanString(user.name);
    const education = firstEntry(user.education);

    const paragraphs = [`Dear Hiring Manager,`];

    paragraphs.push(
        `I am applying for the ${role} role${atCompany(jobData.company_name)}. ${strongestMatchSentence(user, matchedKeywords)}`
    );

    const expPara = experienceEvidence(user) || skillListSentence(user.skills);
    if (expPara) paragraphs.push(expPara);

    const projPara = projectEvidence(user);
    if (projPara) {
        paragraphs.push(projPara);
    } else if (cleanString(education?.degree)) {
        const institution = cleanString(education.institution);
        const year = cleanString(education.year);
        paragraphs.push(
            `I hold a ${cleanString(education.degree)}${institution ? ` from ${institution}` : ''}${year ? ` (${year})` : ''}, which gave me a strong foundation for this work.`
        );
    } else if (!expPara) {
        const skillsSentence = skillListSentence(user.skills);
        if (skillsSentence) paragraphs.push(skillsSentence);
    }

    const responsibilities = cleanStringList(jobData.responsibilities);
    const fit = responsibilities.length > 0
        ? ` In particular, my experience maps well to work such as ${responsibilities[0].charAt(0).toLowerCase() + responsibilities[0].slice(1)}.`
        : '';
    paragraphs.push(
        `${fit} I would welcome the opportunity to discuss my fit for this role further. Thank you for your time and consideration.`.trim()
    );

    paragraphs.push(`Sincerely,\n${name}`);
    return paragraphs.join('\n\n');
}

module.exports = { buildFallbackEmail, buildFallbackCoverLetter };
