const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');
const mongoose = require('mongoose');
const path = require('path');
const fs = require('fs');

// Load .env relative to this file, not the cwd — otherwise booting from
// the repo root silently loads zero variables.
dotenv.config({ path: path.join(__dirname, '.env') });

const isVercel = process.env.VERCEL === '1';

// Fail fast locally on missing required config instead of serving a
// half-broken API. On Vercel, log loudly (dashboard env misconfig) but
// keep the process up so /api/health stays reachable for diagnosis.
const requiredEnv = ['MONGODB_URI', 'JWT_SECRET'];
const missingEnv = requiredEnv.filter((key) => !process.env[key]);
if (missingEnv.length > 0) {
    console.error(`Missing required environment variables: ${missingEnv.join(', ')}`);
    if (!isVercel && process.env.NODE_ENV !== 'test') {
        console.error('Refusing to start with missing required environment variables.');
        process.exit(1);
    }
}

const app = express();
app.set('trust proxy', 1);

// ─── CORS ────────────────────────────────────────────────────
// Exact configured frontend origin (trailing slash stripped).
// Vercel preview domains are allowed only when the configured origin
// is itself a *.vercel.app host. With no CLIENT_URL set, only local
// dev origins are allowed (fail closed, never wildcard).
const configuredOrigin = (process.env.CLIENT_URL || '').trim().replace(/\/+$/, '');

function isAllowedOrigin(origin) {
    if (!origin) return true;
    if (configuredOrigin) {
        if (origin === configuredOrigin) return true;
        return /\.vercel\.app$/i.test(configuredOrigin)
            && /^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(origin);
    }
    return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
}

function allowedOriginFor(req) {
    const origin = req.headers.origin;
    if (!origin) return configuredOrigin || 'http://localhost:5173';
    return isAllowedOrigin(origin) ? origin : (configuredOrigin || 'http://localhost:5173');
}

app.use(cors({
    origin: (origin, cb) => cb(null, isAllowedOrigin(origin)),
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
}));

// 2 MB: comfortably above our JSON payloads, below Vercel's 4.5 MB body cap.
app.use(express.json({ limit: '2mb' }));

// Ensure upload directories exist (dynamic for Vercel read-only filesystem).
// Uploads are NOT served statically — resumes are private. Files are
// processed in-request and PDFs are re-generated on demand via
// authenticated routes (/api/job/pdf/:id).
const uploadDir = isVercel ? '/tmp/uploads' : path.join(__dirname, 'uploads');
const pdfBuildsDir = isVercel ? '/tmp/uploads/pdfbuilds' : path.join(uploadDir, 'pdfbuilds');
try {
    if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
    if (!fs.existsSync(pdfBuildsDir)) fs.mkdirSync(pdfBuildsDir, { recursive: true });
} catch (err) {
    console.warn('Warning: Could not create upload directories:', err.message);
}

// Routes
const authRoutes = require('./routes/authRoutes');
const userRoutes = require('./routes/userRoutes');
const jobRoutes = require('./routes/jobRoutes');

app.use('/api/auth', authRoutes);
app.use('/api/user', userRoutes);
app.use('/api/job', jobRoutes);

// Health check — shallow for platform probes, plus the DB state so a
// green "ok" is not mistaken for a fully working app.
app.get('/api/health', async (req, res) => {
    // Await the in-flight connection so a cold instance doesn't report
    // "disconnected" while mongoose is still connecting.
    await connectDb().catch(() => {});
    res.json({
        status: 'ok',
        provider: process.env.AI_PROVIDER || 'openrouter',
        db: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
    });
});

// Error Handling Middleware (always set CORS headers so browser doesn't block error responses)
app.use((err, req, res, next) => {
    console.error(err.stack);
    res.header('Access-Control-Allow-Origin', allowedOriginFor(req));
    res.header('Vary', 'Origin');
    if (isAllowedOrigin(req.headers.origin)) {
        res.header('Access-Control-Allow-Credentials', 'true');
    }

    let status = 500;
    let message = 'Internal server error';
    if (err.name === 'MulterError') {
        status = 400;
        message = err.code === 'LIMIT_FILE_SIZE' ? 'File too large' : 'Invalid upload';
    } else if (err.message === 'Images and PDFs only!') {
        status = 400;
        message = err.message;
    }

    res.status(status).json({ success: false, message });
});

const PORT = process.env.PORT || 5000;

// Cached connection promise: on serverless the module (and this promise)
// is reused across warm invocations instead of reconnecting per request.
let mongoPromise = null;
function connectDb() {
    if (!process.env.MONGODB_URI) return Promise.resolve();
    if (!mongoPromise) {
        mongoPromise = mongoose.connect(process.env.MONGODB_URI)
            .then(() => console.log('✓ Connected to MongoDB'))
            .catch((err) => {
                console.error('✗ MongoDB connection error:', err.message);
                mongoPromise = null;
                throw err;
            });
    }
    return mongoPromise;
}
connectDb().catch(() => {});

let server = null;
if (!isVercel) {
    server = app.listen(PORT, () => console.log(`✓ Server running on port ${PORT}`));
}

module.exports = app;
// Exposed for tests (ephemeral port via PORT=0).
if (server) module.exports.server = server;
