// ─── Prompt Skill: Cold Email ──────────────────────────────
// Runtime prompt skill, loaded ONLY when options.email is set.
// Structure/banned-phrase rules live here; signature guaranteed
// afterwards in code (ensureEmailSignature in jobRoutes.js) and
// a deterministic fallback (utils/fallbackDocs.js) replaces the
// email entirely when the AI call fails.
function buildPrompt({ targetRole, companyName = '', jdSkills = '', jdResp = '', userProfile = '', candidateName = '' }) {
    return `You are a senior technical recruiter writing a cold email for a job application. Write the email a strong real candidate would send: specific, structured, and easy to scan in 10 seconds. Do not write a resume summary squeezed into one paragraph.

Job: ${targetRole} at ${companyName}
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
${candidateName}
<phone from profile> | <email from profile>
<portfolio or GitHub from profile, only if present>

RULES:
- 120-150 words total including the signature block.
- Subject line format: "Application for the ${targetRole} role — ${candidateName}". Nothing else.
- BANNED phrases: "I am writing to express my interest", "perfect fit", "team player", "quick learner", "hardworking", "I am confident in my ability". Show evidence instead of claiming traits.
- BANNED: keyword-list sentences ("Proficient in X, Y, Z, A, B..."), generic praise of the company you cannot support from the JD, invented metrics/dates/availability, markdown of any kind.
- Every sentence must either name a real project/experience or map a real profile skill to a JD requirement. If a sentence does neither, delete it.
- Separate paragraphs with \\n\\n inside the JSON string so the rendered email keeps its line breaks.

Return ONLY valid JSON matching exactly this format:
{
  "subject": "",
  "body": ""
}`;
}

module.exports = {
    id: 'cold-email',
    piece: 'email',
    maxTokens: 1500,
    budgetMs: 20000, // fail fast into deterministic fallback
    buildPrompt,
};
