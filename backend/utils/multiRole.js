// ─── Multi-role poster handling ────────────────────────────
// Hiring-poster images ("WE ARE HIRING — OPEN POSITIONS: X, Y, Z")
// carry no JD text and no skills list: just N role titles, a company,
// and usually an email. The single-job parse/batch prompts used to
// collapse those into one mashed-up title with empty skills.
//
// Detection here is deterministic (same philosophy as the hr_email
// regex guarantee in jobRoutes.js): the AI is asked to expand per
// role, but when it collapses, detectRoleList still finds the titles
// in the raw (OCR'd) text and the route expands them in code.

// Core skills a title plainly implies. Used ONLY to fill
// skills_required when the source lists none (poster / title-only
// posting) and to score deterministic fallback matches — never to
// claim the candidate has these skills.
const TITLE_SKILL_RULES = [
    [/\bmern\b/i, ['MongoDB', 'Express.js', 'React', 'Node.js']],
    [/\bmean\b/i, ['MongoDB', 'Express.js', 'Angular', 'Node.js']],
    [/react/i, ['React', 'JavaScript']],
    [/angular/i, ['Angular', 'TypeScript']],
    [/node/i, ['Node.js', 'JavaScript']],
    [/vue/i, ['Vue.js', 'JavaScript']],
    [/flutter/i, ['Flutter', 'Dart']],
    [/android/i, ['Android', 'Kotlin']],
    [/ios|swift/i, ['iOS', 'Swift']],
    [/python|django|flask/i, ['Python']],
    [/\bjava\b|spring/i, ['Java']],
    [/\.net|dotnet|c#/i, ['C#', '.NET']],
    [/devops|site reliability|kubernetes/i, ['DevOps', 'Kubernetes', 'CI/CD']],
    [/data (analyst|scientist)|machine learning|ml engineer/i, ['Python', 'Data Analysis']],
    [/ui\s*[/-]\s*ux|ux designer|product designer|ui designer/i, ['UI Design', 'UX Design', 'Figma']],
    [/front[\s-]?end/i, ['HTML', 'CSS', 'JavaScript']],
    [/back[\s-]?end/i, ['Node.js', 'Databases']],
    [/full[\s-]?stack/i, ['HTML', 'CSS', 'JavaScript']],
    [/ros\b|robotics/i, ['ROS', 'Robotics']],
    [/digital marketing|seo|marketing executive/i, ['Digital Marketing', 'SEO']],
    [/tester|qa engineer|quality assurance/i, ['Manual Testing', 'Test Cases']],
];

function titleImpliedSkills(title) {
    const skills = [];
    for (const [re, implied] of TITLE_SKILL_RULES) {
        if (!re.test(String(title || ''))) continue;
        for (const s of implied) if (!skills.includes(s)) skills.push(s);
    }
    return skills;
}

const SECTION_MARKER = /(open positions?|openings?|vacanc(y|ies)|positions available|hiring for|now hiring|we are hiring)/i;
// Poster boilerplate that shares lines/columns with the role list.
const BOILERPLATE = /\b(send your resume|apply now|apply here|send resume|how to apply|visit (our|the)|contact (us|info)|follow us|for more details|more info)\b/i;
const EMAIL_URL = /\S+@\S+\.\S+|www\.\S+|https?:\/\/\S+/gi;

function cleanChunk(text) {
    const words = String(text || '')
        .replace(EMAIL_URL, ' ')
        .replace(BOILERPLATE, ' ')
        .replace(/\bUl\/UX\b/g, 'UI/UX') // OCR confuses UI's I with l
        .split(/\s+/)
        .filter(Boolean);
    // Drop leading OCR junk tokens: bullet glyphs (◆ & ® €) and stray
    // numbers that precede the real title ("24 & ROS Engineer").
    while (words.length > 1 && (/^\d+$/.test(words[0]) || /^[^A-Za-z0-9]+$/.test(words[0]))) {
        words.shift();
    }
    return words.join(' ')
        .replace(/^[^A-Za-z0-9]+/, '')
        .replace(/[^A-Za-z0-9][^A-Za-z0-9\s]*$/, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function looksLikeTitle(text) {
    const t = cleanChunk(text);
    if (!t) return null;
    const words = t.split(' ').filter(Boolean);
    if (words.length < 1 || words.length > 6) return null;
    if (!words.some((w) => /[A-Za-z]{3,}/.test(w))) return null;
    // ALL-CAPS short lines are headings ("HIRING"), not titles.
    if (t === t.toUpperCase() && words.length <= 2 && !/\b(UX|UI|ROS|SEO|QA|ML)\b/.test(t)) return null;
    if (/\b(hiring|positions?|openings?|resume|apply)\b/i.test(t) && words.length <= 2) return null;
    return t;
}

// Extract listed role titles from poster-style text. Returns [] when
// no positions section exists or fewer than 2 titles are found (a
// single title needs no expansion). OCR junk glyphs, emails, URLs and
// "Apply Now"-style boilerplate sharing the line are stripped.
function detectRoleList(text) {
    const raw = String(text || '');
    const marker = SECTION_MARKER.exec(raw);
    if (!marker) return [];
    const tail = raw.slice(marker.index + marker[0].length);

    const titles = [];
    const seen = new Set();
    for (const line of tail.split(/\r?\n/)) {
        // A line may carry boilerplate + a title ("Apply Now & ROS Engineer")
        // or several comma-separated titles.
        const chunks = line.includes(',') ? line.split(',') : [line];
        for (const chunk of chunks) {
            for (const part of chunk.split(/\s{2,}/)) {
                const title = looksLikeTitle(part);
                if (!title) continue;
                const key = normalizeTitle(title);
                if (seen.has(key)) continue;
                seen.add(key);
                titles.push(title);
                if (titles.length >= 10) return titles;
            }
        }
    }
    return titles.length >= 2 ? titles : [];
}

function normalizeTitle(title) {
    return String(title || '')
        .toLowerCase()
        .replace(/\bul\b/g, 'ui') // OCR reads UI as Ul
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
}

// Fuzzy title equality for dedupe between AI titles (spelling fixed)
// and OCR detector titles (may carry OCR misspellings).
function sameRoleTitle(a, b) {
    const na = normalizeTitle(a);
    const nb = normalizeTitle(b);
    if (!na || !nb) return false;
    if (na === nb) return true;
    const ta = new Set(na.split(' ').filter(Boolean));
    const tb = new Set(nb.split(' ').filter(Boolean));
    const common = [...ta].filter((w) => tb.has(w)).length;
    const smaller = Math.min(ta.size, tb.size);
    return smaller > 0 && common / smaller >= 0.6;
}

const GENERIC_TITLE_WORDS = new Set([
    'engineer', 'developer', 'executive', 'designer', 'analyst', 'manager',
    'specialist', 'associate', 'senior', 'junior', 'lead', 'staff', 'position',
]);

function skillHit(skill, corpusNorm) {
    const s = normalizeTitle(skill).replace(/ /g, '');
    if (!s) return false;
    return corpusNorm.some((c) =>
        c === s ||
        (s.length >= 4 && c.includes(s)) ||
        (c.length >= 4 && s.includes(c))
    );
}

// Deterministic match score (0-100) for a title-only role: share of
// title-implied skills present in the candidate corpus (skills +
// summary + experience/project text). Falls back to distinctive
// title words when no implied skills are known for the title.
function scoreTitleMatch(title, candidateText) {
    const corpusNorm = [String(candidateText || '')]
        .join(' ')
        .split(/[^A-Za-z0-9+#.]+/)
        .map((w) => normalizeTitle(w).replace(/ /g, ''))
        .filter(Boolean);

    const implied = titleImpliedSkills(title);
    if (implied.length > 0) {
        const hits = implied.filter((s) => skillHit(s, corpusNorm)).length;
        return Math.round((hits / implied.length) * 100);
    }
    const words = normalizeTitle(title).split(' ').filter((w) => w.length >= 4 && !GENERIC_TITLE_WORDS.has(w));
    if (words.length === 0) return 0;
    const hits = words.filter((w) => corpusNorm.includes(w)).length;
    return Math.round((hits / words.length) * 100);
}

module.exports = {
    detectRoleList,
    titleImpliedSkills,
    scoreTitleMatch,
    sameRoleTitle,
    normalizeTitle,
};
