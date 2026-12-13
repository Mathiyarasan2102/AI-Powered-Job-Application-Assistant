const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { protect } = require('../middleware/auth');
const { authLimiter } = require('../middleware/rateLimit');

const r = express.Router();

const generateToken = (id) => {
    return jwt.sign({ id }, process.env.JWT_SECRET, { expiresIn: '30d' });
};

const normalizeEmail = (email) => (typeof email === 'string' ? email.trim().toLowerCase() : '');
const isValidEmail = (email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

r.post('/register', authLimiter, async (req, res) => {
    try {
        const { name, email, password } = req.body || {};
        const normalizedEmail = normalizeEmail(email);

        if (
            typeof name !== 'string' || !name.trim()
            || !isValidEmail(normalizedEmail)
            || typeof password !== 'string' || password.length < 8
        ) {
            return res.status(400).json({
                success: false,
                message: 'Valid name, email and a password of at least 8 characters are required',
            });
        }

        if (!process.env.JWT_SECRET) {
            console.error('JWT_SECRET is not configured');
            return res.status(500).json({ success: false, message: 'Server configuration error' });
        }

        const userExists = await User.findOne({ email: normalizedEmail });
        if (userExists) return res.status(400).json({ success: false, message: 'User already exists' });

        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(password, salt);

        const user = await User.create({ name: name.trim(), email: normalizedEmail, password: hashedPassword });

        res.status(201).json({
            success: true,
            user: { _id: user._id, name: user.name, email: user.email },
            token: generateToken(user._id)
        });
    } catch (err) {
        if (err.code === 11000) {
            return res.status(400).json({ success: false, message: 'User already exists' });
        }
        console.error('Register error:', err.message);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
});

r.post('/login', authLimiter, async (req, res) => {
    try {
        const { email, password } = req.body || {};
        const normalizedEmail = normalizeEmail(email);

        if (!normalizedEmail || typeof password !== 'string' || !password) {
            return res.status(400).json({ success: false, message: 'Email and password are required' });
        }

        if (!process.env.JWT_SECRET) {
            console.error('JWT_SECRET is not configured');
            return res.status(500).json({ success: false, message: 'Server configuration error' });
        }

        const user = await User.findOne({ email: normalizedEmail });
        if (!user) return res.status(400).json({ success: false, message: 'Invalid credentials' });

        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) return res.status(400).json({ success: false, message: 'Invalid credentials' });

        res.json({
            success: true,
            user: { _id: user._id, name: user.name, email: user.email, skills: user.skills },
            token: generateToken(user._id)
        });
    } catch (err) {
        console.error('Login error:', err.message);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
});

r.get('/me', protect, async (req, res) => {
    try {
        res.json({ success: true, user: req.user });
    } catch (error) {
        console.error('Get current user error:', error.message);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
});

module.exports = r;
