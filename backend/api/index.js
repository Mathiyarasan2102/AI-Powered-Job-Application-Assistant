// Vercel function entrypoint. The Express app lives in ../server.js;
// this file exists so Vercel detects and bundles it as a serverless
// function (root-level server.js entry failed invocation on Vercel).
module.exports = require('../server');
