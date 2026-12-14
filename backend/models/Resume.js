const mongoose = require('mongoose');

const resumeSchema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    jobTitle: String,
    companyName: String,
    hrEmail: String, // HR/recruiter address found in JD (for Gmail To:)
    contentJson: Object, // The AI generated structured resume data
    emailSubject: String, // The AI generated email subject
    emailDraft: String,  // The AI generated cold email
    coverLetterDraft: String, // The AI generated cover letter
    keywordScore: Number,
    missingKeywords: [String],
    matchedKeywords: [String]
}, { timestamps: true });

module.exports = mongoose.model('Resume', resumeSchema);
