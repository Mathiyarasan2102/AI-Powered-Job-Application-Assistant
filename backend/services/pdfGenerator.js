const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const ejs = require('ejs');
const puppeteer = require('puppeteer-core');
const ensureDir = require('../utils/ensureDir');
const {
    cleanString,
    cleanStringList,
    normalizeSkills,
    buildResumeFilename,
} = require('../utils/resumeData');

let chromium = null;
try {
    chromium = require('@sparticuz/chromium');
} catch (e) {
    chromium = null;
}

// ──────────────────────────────────────────────────────────
// HTML → PDF Resume Generator (Puppeteer)
// Replaces the old LaTeX-based pipeline entirely.
// ──────────────────────────────────────────────────────────

const isVercel = process.env.VERCEL === '1';
const TEMPLATE_DIR = path.join(__dirname, '../templates');
const BUILD_DIR = isVercel ? '/tmp/uploads/pdfbuilds' : path.join(__dirname, '../uploads/pdfbuilds');

/**
 * Sanitize user input to prevent script injection.
 * Strips <script> tags and event handlers, but allows normal text.
 * EJS's `<%= %>` handles HTML entity escaping automatically.
 */
function sanitizeString(val) {
    if (val === null || val === undefined) return '';
    return String(val)
        .replace(/<script[\s>]/gi, '')
        .replace(/<\/script>/gi, '')
        .replace(/on\w+\s*=/gi, '');
}

/**
 * Deep-sanitize an object/array: recursively strips dangerous patterns.
 */
function deepSanitize(obj) {
    if (typeof obj === 'string') return sanitizeString(obj);
    if (Array.isArray(obj)) return obj.map(deepSanitize);
    if (obj && typeof obj === 'object') {
        const result = {};
        for (const [key, value] of Object.entries(obj)) {
            result[key] = deepSanitize(value);
        }
        return result;
    }
    return obj;
}

/**
 * Validate the resume JSON structure.
 * Returns an object with { valid, errors }.
 */
function validateResumeData(data) {
    const errors = [];
    
    if (!data || typeof data !== 'object') {
        return { valid: false, errors: ['Resume data must be an object'] };
    }
    if (!data.name || typeof data.name !== 'string') {
        errors.push('Missing or invalid "name" field');
    }
    if (data.experience && !Array.isArray(data.experience)) {
        errors.push('"experience" must be an array');
    }
    if (data.projects && !Array.isArray(data.projects)) {
        errors.push('"projects" must be an array');
    }
    if (data.education && !Array.isArray(data.education)) {
        errors.push('"education" must be an array');
    }
    if (data.certifications && !Array.isArray(data.certifications)) {
        errors.push('"certifications" must be an array');
    }
    if (data.skills !== undefined && data.skills !== null
        && typeof data.skills !== 'object' && typeof data.skills !== 'string') {
        errors.push('"skills" must be an object, array, or string');
    }
    if (data.summary !== undefined && data.summary !== null && typeof data.summary !== 'string') {
        errors.push('"summary" must be a string');
    }

    return { valid: errors.length === 0, errors };
}

/**
 * Allow only http(s) URLs in generated PDF links. Bare hosts get https://,
 * dangerous schemes (javascript:, data:, vbscript:) are dropped.
 */
function sanitizeUrl(val) {
    if (!val) return '';
    let url = String(val).trim();
    if (!url) return '';
    if (/^(javascript|data|vbscript):/i.test(url)) return '';
    if (!/^https?:\/\//i.test(url) && !/^mailto:/i.test(url)) {
        url = 'https://' + url.replace(/^\/+/, '');
    }
    return url;
}

/**
 * Build the links array for the template from resume data fields.
 */
function buildLinks(data) {
    const links = [];
    for (const field of ['github', 'linkedin', 'portfolio']) {
        const url = sanitizeUrl(data[field]);
        if (url) {
            links.push({
                url,
                label: url.replace(/^https?:\/\/(www\.)?/, '')
            });
        }
    }
    return links;
}

/**
 * Render the EJS resume template to an HTML string.
 */
async function renderTemplate(resumeData, templateName = 'resume.ejs') {
    const templatePath = path.join(TEMPLATE_DIR, templateName);

    if (!fs.existsSync(templatePath)) {
        throw new Error(`Resume template not found: ${templatePath}`);
    }

    // Strip dangerous patterns (script tags, event handlers)
    // EJS `<%= %>` handles entity escaping automatically
    const safeData = deepSanitize(resumeData);

    // Build availability label
    const remote = safeData.openToRemote;
    const relocate = safeData.openToRelocate;
    let openTo = '';
    if (remote && relocate) openTo = 'Open to Remote & Relocation';
    else if (remote) openTo = 'Open to Remote';
    else if (relocate) openTo = 'Open to Relocation';

    // Build template locals. Skills/entries are re-cleaned here as a
    // last line of defense: resumes saved before the completeness
    // fix can still hold empty categories ({"": ["React"]}) or empty
    // bullets, which must never reach the template. normalizeSkills
    // returns null when nothing usable remains, and the template
    // then omits the section instead of rendering an empty heading.
    const cleanEntries = (list, fields) => (Array.isArray(list) ? list : [])
        .filter((e) => e && typeof e === 'object')
        .map((e) => {
            const out = { ...e };
            for (const f of fields) out[f] = cleanString(e[f]);
            out.description = cleanStringList(e.description);
            return out;
        })
        .filter((e) => fields.some((f) => e[f]) || e.description.length > 0);

    const locals = {
        name: safeData.name || '',
        title: safeData.title || '',
        email: safeData.email || '',
        phone: safeData.phone || '',
        location: safeData.location || '',
        openTo,
        summary: safeData.summary || '',
        skills: normalizeSkills(safeData.skills, []),
        experience: cleanEntries(safeData.experience, ['title', 'company', 'location', 'startDate', 'endDate']),
        projects: cleanEntries(safeData.projects, ['title', 'github', 'demo', 'link']).map((proj) => {
            const technologies = cleanStringList(proj.technologies);
            return {
                ...proj,
                technologies: technologies.length > 0 ? technologies : null,
                github: sanitizeUrl(proj.github),
                demo: sanitizeUrl(proj.demo || proj.link),
            };
        }),
        education: cleanEntries(safeData.education, ['degree', 'institution', 'year', 'score']),
        certifications: cleanStringList(safeData.certifications),
        links: buildLinks(safeData),
    };

    const templateStr = fs.readFileSync(templatePath, 'utf-8');
    return ejs.render(templateStr, locals, { filename: templatePath });
}

module.exports = {
    /**
     * Generate a PDF from structured resume JSON data.
     *
     * Flow: JSON → EJS Template → HTML → Puppeteer → PDF
     *
     * @param {Object}  resumeData   Structured resume JSON from AI
     * @param {string}  username     Sanitised username for the filename
     * @param {string}  jobrole      Target job role (slug for filename)
     * @param {string}  company      Target company (slug for filename)
     * @param {string|null} displayJobTitle  Human-readable job title for the PDF header
     * @returns {{ pdfPath: string, filename: string }}
     */
    async generatePdf(resumeData, username, jobrole, company, displayJobTitle = null) {
        // 1. Validate JSON structure
        const { valid, errors } = validateResumeData(resumeData);
        if (!valid) {
            throw new Error(`Invalid resume data: ${errors.join('; ')}`);
        }

        // 2. Set the role title displayed on the PDF
        const data = { ...resumeData };
        data.title = (displayJobTitle || jobrole || 'Software Engineer').toUpperCase();

        // 3. Render HTML from template
        const html = await renderTemplate(data);

        // 4. Ensure output directory exists
        ensureDir(BUILD_DIR);

        // 5. Download filename MUST be USER_NAME_ROLE_COMPANY_NAME.pdf.
        // The on-disk path keeps a random suffix so concurrent builds
        // in the shared build dir cannot collide/overwrite each other;
        // only the returned (download) filename is the exact format.
        const downloadFilename = buildResumeFilename(username, displayJobTitle || jobrole, company);
        const filenameBase = downloadFilename.replace(/\.pdf$/i, '')
            .slice(0, 180) + '_' + crypto.randomBytes(4).toString('hex');
        const pdfPath = path.join(BUILD_DIR, `${filenameBase}.pdf`);

        // 6. Launch Puppeteer and generate PDF
        let browser = null;
        try {
            const isVercelEnv = process.env.VERCEL === '1';
            const launchOptions = {
                headless: isVercelEnv ? 'shell' : true,
                args: isVercelEnv && chromium ? chromium.args : [
                    '--no-sandbox',
                    '--disable-setuid-sandbox',
                    '--disable-dev-shm-usage',
                    '--disable-gpu',
                    '--font-render-hinting=none'
                ]
            };
            if (isVercelEnv && chromium) {
                launchOptions.executablePath = await chromium.executablePath();
            } else if (process.env.CHROME_PATH) {
                launchOptions.executablePath = process.env.CHROME_PATH;
            } else {
                // puppeteer-core ships no browser: use an installed Chrome.
                // (Previously this branch passed neither executablePath nor
                // channel, so PDF generation always failed locally.)
                launchOptions.channel = 'chrome';
            }
            browser = await puppeteer.launch(launchOptions);

            const page = await browser.newPage();
            // Set viewport to exact printable area (US Letter minus 0.5in margins: 720x960 px at 96 DPI)
            await page.setViewport({ width: 720, height: 960 });

            const MAX_ATTEMPTS = 5;
            let currentAttempt = 0;
            let finalHtml = html;
            let currentData = JSON.parse(JSON.stringify(data)); // Deep copy for mutability

            while (currentAttempt < MAX_ATTEMPTS) {
                if (currentAttempt === 1) {
                    // Level 1 Compression: Slight font and gap reduction
                    finalHtml = (await renderTemplate(currentData)) + `<style>html { font-size: 9.5pt !important; } .section { margin-top: 4pt !important; }</style>`;
                } else if (currentAttempt === 2) {
                    // Level 2 Compression: Smaller font and trim long experience bullets
                    if (currentData.experience) {
                        currentData.experience.forEach(exp => {
                            if (exp.description && exp.description.length > 3) exp.description.pop();
                        });
                    }
                    finalHtml = (await renderTemplate(currentData)) + `<style>html { font-size: 9pt !important; } .section { margin-top: 3pt !important; }</style>`;
                } else if (currentAttempt === 3) {
                    // Level 3 Compression: Trim project bullets and summary
                    if (currentData.projects) {
                        currentData.projects.forEach(proj => {
                            if (proj.description && proj.description.length > 2) proj.description.pop();
                        });
                    }
                    if (currentData.summary && currentData.summary.length > 350) {
                        currentData.summary = currentData.summary.substring(0, 350) + '...';
                    }
                    finalHtml = (await renderTemplate(currentData)) + `<style>html { font-size: 8.5pt !important; } .section { margin-top: 2pt !important; } .section__title { font-size: 10pt !important; margin-bottom: 2pt !important; padding-bottom: 1pt !important; }</style>`;
                } else if (currentAttempt === 4) {
                    // Level 4 Compression: Max compression, line-height reduction, trim certifications
                    if (currentData.certifications && currentData.certifications.length > 2) {
                        currentData.certifications = currentData.certifications.slice(0, 2);
                    }
                    finalHtml = (await renderTemplate(currentData)) + `<style>html { font-size: 8pt !important; line-height: 1.1 !important; } .section { margin-top: 1pt !important; } .section__title { font-size: 9.5pt !important; padding-bottom: 0pt !important; margin-bottom: 1pt !important; }</style>`;
                }

                await page.setContent(finalHtml, {
                    waitUntil: 'domcontentloaded',
                    timeout: 30000
                });

                // Measure height of the rendered content
                const contentHeight = await page.evaluate(() => {
                    const resumeElement = document.querySelector('.resume');
                    return resumeElement ? resumeElement.scrollHeight : document.body.scrollHeight;
                });

                // 960px is the maximum height for 10-inch printable area at 96 DPI
                if (contentHeight <= 960) {
                    console.log(`✓ PDF fits on one page (Attempt ${currentAttempt + 1}, height: ${contentHeight}px)`);
                    break;
                } else {
                    console.log(`⚠ PDF overflow detected (Attempt ${currentAttempt + 1}: ${contentHeight}px > 960px). Compressing...`);
                    currentAttempt++;
                }
            }

            await page.pdf({
                path: pdfPath,
                format: 'Letter',
                printBackground: true,
                preferCSSPageSize: false,
                margin: {
                    top: '0.38in',
                    bottom: '0.38in',
                    left: '0.5in',
                    right: '0.5in'
                }
            });

            console.log(`✓ PDF generated and optimized: ${downloadFilename}`);
            return { pdfPath, filename: downloadFilename };
        } catch (err) {
            console.error('Puppeteer PDF generation error:', err.message);
            throw new Error(`PDF generation failed: ${err.message}`);
        } finally {
            if (browser) {
                await browser.close();
            }
        }
    },

    /**
     * Validate resume data without generating anything.
     */
    validateResumeData,
    buildResumeFilename
};
