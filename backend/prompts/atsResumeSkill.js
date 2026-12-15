// ─── Prompt Skill: ATS Resume ──────────────────────────────
// Runtime prompt skill (backend equivalent of an agent skill):
// loaded ONLY when options.resume is set, so email/cover-only
// requests never pay its token cost. Contains the ATS checklist
// as prompt rules; completeness is additionally enforced in code
// by normalizeResumeData (utils/resumeData.js), which merges AI
// tailoring over the profile instead of trusting model output.
function buildPrompt({ targetRole, companyName = '', jdSkills = '', jdResp = '', userProfile = '' }) {
    return `You are an advanced AI Resume Engine.
Generate a tailored, ATS-friendly 1-page resume strictly focused on the requested role.

Job Description:
Title: ${targetRole}
Company: ${companyName}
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
}

module.exports = {
    id: 'ats-resume',
    piece: 'resume',
    maxTokens: 4096,
    budgetMs: null, // full default AI budget (see aiService.aiBudgetMs)
    buildPrompt,
};
