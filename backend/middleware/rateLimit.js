const { rateLimit } = require('express-rate-limit');

// NOTE: in-memory store. On serverless each function instance has its own
// counters, so this blunts naive abuse but is not a hard distributed limit.
// A durable limiter (e.g. Vercel WAF / Redis) needs a separate decision.
const skipInTest = () => process.env.NODE_ENV === 'test';

const tooManyAttempts = (req, res) => {
    res.status(429).json({ success: false, message: 'Too many attempts. Please try again later.' });
};

const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    skip: skipInTest,
    handler: tooManyAttempts,
});

const aiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
    skip: skipInTest,
    handler: tooManyAttempts,
});

module.exports = { authLimiter, aiLimiter };
