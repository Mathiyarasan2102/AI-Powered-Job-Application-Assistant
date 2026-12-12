const path = require('path');
const Tesseract = require('tesseract.js');

const isVercel = process.env.VERCEL === '1';

module.exports = {
    async extractTextFromImage(filePath) {
        try {
            const options = {
                langPath: isVercel ? path.join(__dirname, '..') : undefined,
                gzip: isVercel ? false : undefined,
                cachePath: isVercel ? '/tmp' : undefined
            };
            // Remove undefined keys
            Object.keys(options).forEach(key => options[key] === undefined && delete options[key]);
            const result = await Tesseract.recognize(filePath, 'eng', options);
            return result.data.text;
        } catch (error) {
            console.error('OCR Error:', error);
            throw new Error('Failed to extract text from image');
        }
    }
};
