const fs = require('fs');

function ensureDir(dir) {
    try {
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
    } catch (err) {
        console.warn(`Warning: Could not create directory ${dir}:`, err.message);
    }
}

module.exports = ensureDir;
