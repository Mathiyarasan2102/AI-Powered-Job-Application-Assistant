const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const isVercel = process.env.VERCEL === '1';
const uploadDir = isVercel ? '/tmp/uploads' : path.join(__dirname, '../uploads');
try {
    if (!fs.existsSync(uploadDir)) {
        fs.mkdirSync(uploadDir, { recursive: true });
    }
} catch (err) {
    console.warn('Warning: Could not create upload directory:', err.message);
}

const storage = multer.diskStorage({
    destination(req, file, cb) {
        cb(null, uploadDir);
    },
    filename(req, file, cb) {
        // Unguessable name: no user id / timestamp to enumerate.
        cb(null, `${crypto.randomUUID()}${path.extname(file.originalname).toLowerCase()}`);
    }
});

// Extension allowlist, plus mimetype when the client supplies a meaningful
// one. Browsers/OSes send '', 'application/octet-stream', or a wrong type for
// some valid files (e.g. a .pdf picked via drag-drop), so mime alone must not
// reject a known extension — content is verified downstream (PDF signature
// check in userRoutes, OCR/parser in jobRoutes). A known extension paired
// with a *different real* type (e.g. .pdf + image/png) is still rejected.
const ALLOWED_TYPES = {
    '.pdf': ['application/pdf'],
    '.jpg': ['image/jpeg', 'image/jpg'],
    '.jpeg': ['image/jpeg', 'image/jpg'],
    '.png': ['image/png'],
};
const GENERIC_MIMES = new Set(['', 'application/octet-stream', 'binary/octet-stream']);

function fileFilter(req, file, cb) {
    const ext = path.extname(file.originalname).toLowerCase();
    const allowedMimes = ALLOWED_TYPES[ext];
    const mime = (file.mimetype || '').toLowerCase();
    if (allowedMimes && (allowedMimes.includes(mime) || GENERIC_MIMES.has(mime))) {
        return cb(null, true);
    }
    cb(new Error('Images and PDFs only!'));
}

function makeUpload(limits) {
    return multer({ storage, limits, fileFilter });
}

// Single-file routes: 4 MB stays under Vercel's 4.5 MB body limit.
const upload = makeUpload({ fileSize: 4000000 });

// Batch route: total request must also stay under 4.5 MB, so at most
// 4 images of 1 MB each.
upload.batch = makeUpload({ fileSize: 1000000, files: 4 });

module.exports = upload;
