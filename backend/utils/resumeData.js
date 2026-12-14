// ─── Resume data normalization ───────────────────────────────
// The AI is only asked to TAILOR the profile (summary wording, skill
// grouping, bullet phrasing). It is never trusted to reproduce the
// whole profile: free models truncate, drop sections, or return a
// salvaged-but-partial JSON (repairJson in aiService closes the
// brackets), which previously produced resumes that stopped mid-
// skills or lost whole sections. These pure helpers rebuild a
// complete resume deterministically: AI output where present,
// user profile data fills every gap.

function cleanString(val) {
    if (val === null || val === undefined) return '';
    return String(val).trim().replace(/\s+/g, ' ');
}

// Accept an array, a single string, or comma/semicolon-separated text.
function cleanStringList(val) {
    if (Array.isArray(val)) {
        return val.map(cleanString).filter(Boolean);
    }
    if (typeof val === 'string' && val.trim()) {
        return val.split(/[,;\n•]+/).map(cleanString).filter(Boolean);
    }
    return [];
}

function dedupePreserve(list) {
    const seen = new Set();
    const out = [];
    for (const item of list) {
        const key = item.toLowerCase();
        if (!seen.has(key)) {
            seen.add(key);
            out.push(item);
        }
    }
    return out;
}

// Normalize skills from whatever shape the model returned
// (object of categories, flat array, or string) into a category
// object for the template. Empty categories are renamed, empty
// values dropped, and every profile skill the model dropped is
// appended — a resume must never render ": [" or lose skills.
function normalizeSkills(input, profileSkills = []) {
    const categories = new Map(); // category name -> deduped skill list

    const addAll = (category, skills) => {
        const cat = cleanString(category) || 'Technical Skills';
        const existing = categories.get(cat) || [];
        categories.set(cat, dedupePreserve([...existing, ...skills]));
    };

    if (Array.isArray(input)) {
        addAll('Technical Skills', cleanStringList(input));
    } else if (typeof input === 'string') {
        addAll('Technical Skills', cleanStringList(input));
    } else if (input && typeof input === 'object') {
        for (const [category, skills] of Object.entries(input)) {
            addAll(category, cleanStringList(skills));
        }
    }

    // Merge profile skills the AI dropped (case-insensitive).
    const present = new Set(
        [...categories.values()].flat().map((s) => s.toLowerCase())
    );
    const missing = cleanStringList(profileSkills).filter(
        (s) => !present.has(s.toLowerCase())
    );
    if (missing.length > 0) {
        const firstCategory = categories.keys().next().value || 'Technical Skills';
        addAll(firstCategory, missing);
    }

    const result = {};
    for (const [category, skills] of categories) {
        if (skills.length > 0) result[category] = skills;
    }
    return Object.keys(result).length > 0 ? result : null;
}

function normalizeExperience(list, profileList = []) {
    const normalizeEntry = (exp) => {
        if (!exp || typeof exp !== 'object') return null;
        const entry = {
            title: cleanString(exp.title),
            company: cleanString(exp.company),
            location: cleanString(exp.location),
            startDate: cleanString(exp.startDate),
            endDate: cleanString(exp.endDate),
            description: cleanStringList(exp.description),
        };
        return (entry.title || entry.company || entry.description.length > 0) ? entry : null;
    };

    const out = (Array.isArray(list) ? list : []).map(normalizeEntry).filter(Boolean);
    const represented = new Set(
        out.map((e) => `${e.title}|${e.company}`.toLowerCase())
    );
    for (const profileEntry of (Array.isArray(profileList) ? profileList : [])) {
        const entry = normalizeEntry(profileEntry);
        if (!entry) continue;
        const key = `${entry.title}|${entry.company}`.toLowerCase();
        if (!represented.has(key)) {
            out.push(entry);
            represented.add(key);
        }
    }
    return out;
}

function normalizeProjects(list, profileList = []) {
    const normalizeEntry = (proj) => {
        if (!proj || typeof proj !== 'object') return null;
        const entry = {
            title: cleanString(proj.title),
            technologies: cleanStringList(proj.technologies),
            description: cleanStringList(proj.description),
            github: cleanString(proj.github),
            demo: cleanString(proj.demo) || cleanString(proj.link),
        };
        return (entry.title || entry.description.length > 0) ? entry : null;
    };

    const out = (Array.isArray(list) ? list : []).map(normalizeEntry).filter(Boolean);
    const represented = new Set(out.map((p) => p.title.toLowerCase()));
    for (const profileEntry of (Array.isArray(profileList) ? profileList : [])) {
        const entry = normalizeEntry(profileEntry);
        if (!entry) continue;
        const key = entry.title.toLowerCase();
        if (!represented.has(key)) {
            out.push(entry);
            represented.add(key);
        }
    }
    return out;
}

function normalizeEducation(list, profileList = []) {
    const normalizeEntry = (edu) => {
        if (!edu || typeof edu !== 'object') return null;
        const entry = {
            degree: cleanString(edu.degree),
            institution: cleanString(edu.institution),
            year: cleanString(edu.year),
            score: cleanString(edu.score),
        };
        return (entry.degree || entry.institution) ? entry : null;
    };

    const out = (Array.isArray(list) ? list : []).map(normalizeEntry).filter(Boolean);
    const represented = new Set(
        out.map((e) => `${e.degree}|${e.institution}`.toLowerCase())
    );
    for (const profileEntry of (Array.isArray(profileList) ? profileList : [])) {
        const entry = normalizeEntry(profileEntry);
        if (!entry) continue;
        const key = `${entry.degree}|${entry.institution}`.toLowerCase();
        if (!represented.has(key)) {
            out.push(entry);
            represented.add(key);
        }
    }
    return out;
}

function normalizeCertifications(list, profileList = []) {
    return dedupePreserve([
        ...cleanStringList(list),
        ...cleanStringList(profileList),
    ]);
}

// Deterministic summary used only when the AI returned nothing
// usable. Built strictly from profile facts — no invented metrics,
// dates, or employers.
function buildFallbackSummary(user = {}, targetRole = '') {
    const role = cleanString(targetRole) || 'Software Developer';
    const skills = cleanStringList(user.skills).slice(0, 6);
    let summary = `${role}`;
    if (skills.length > 0) summary += ` skilled in ${skills.join(', ')}`;

    const latestExp = Array.isArray(user.experience) ? user.experience[0] : null;
    if (latestExp && cleanString(latestExp.title) && cleanString(latestExp.company)) {
        summary += `. Hands-on experience as ${cleanString(latestExp.title)} at ${cleanString(latestExp.company)}`;
    }
    if (skills.length > 0) {
        summary += ', with a focus on building responsive, production-ready web applications.';
    } else {
        summary += ' focused on building responsive, production-ready web applications.';
    }
    return summary;
}

// Merge AI output with the profile into a complete resume payload.
// aiData may be null (generation failed) or partial (truncated).
function normalizeResumeData(aiData, user = {}, targetRole = '') {
    const base = (aiData && typeof aiData === 'object') ? aiData : {};

    let summary = cleanString(base.summary);
    if (summary.length < 30) {
        const profileSummary = cleanString(user.summary);
        summary = profileSummary.length >= 30
            ? profileSummary
            : buildFallbackSummary(user, targetRole);
    }

    return {
        summary,
        skills: normalizeSkills(base.skills, user.skills),
        experience: normalizeExperience(base.experience, user.experience),
        projects: normalizeProjects(base.projects, user.projects),
        education: normalizeEducation(base.education, user.education),
        certifications: normalizeCertifications(base.certifications, user.certifications),
    };
}

// ─── PDF filename ────────────────────────────────────────────
// Required download name: USER_NAME_ROLE_COMPANY_NAME.pdf
// e.g. Mathiyarasan_P_Full_Stack_Developer_Intern_RX_SQUARE.pdf
function slugifyFilenamePart(val) {
    return String(val || '')
        .trim()
        .replace(/[^a-zA-Z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '');
}

function buildResumeFilename(name, role, company) {
    const parts = [name, role, company]
        .map(slugifyFilenamePart)
        .filter(Boolean);
    if (parts.length === 0) return 'Resume.pdf';
    return `${parts.join('_')}.pdf`;
}

module.exports = {
    cleanString,
    cleanStringList,
    normalizeSkills,
    normalizeExperience,
    normalizeProjects,
    normalizeEducation,
    normalizeCertifications,
    buildFallbackSummary,
    normalizeResumeData,
    slugifyFilenamePart,
    buildResumeFilename,
};
