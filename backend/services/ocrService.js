const path = require('path');
const Tesseract = require('tesseract.js');

const isVercel = process.env.VERCEL === '1';

// Poster/screenshot text is often small and low-contrast (e.g. colored
// role lists). Raw Tesseract misses it almost entirely, while a 2-3x
// upscale + grayscale + contrast stretch recovers it. sharp is loaded
// lazily here (same cold-start reasoning as the lazy require in
// jobRoutes.js) and any failure falls back to the raw image.
async function preprocess(filePath) {
    try {
        const sharp = require('sharp');
        const meta = await sharp(filePath).metadata();
        const width = meta.width || 0;
        const targetWidth = width > 0 && width < 900 ? width * 3 : width < 1600 ? width * 2 : width;
        let pipe = sharp(filePath);
        if (targetWidth !== width) pipe = pipe.resize({ width: targetWidth });
        return await pipe.grayscale().normalize().png().toBuffer();
    } catch {
        return filePath;
    }
}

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
            const input = await preprocess(filePath);
            const result = await Tesseract.recognize(input, 'eng', options);
            return result.data.text;
        } catch (error) {
            console.error('OCR Error:', error);
            throw new Error('Failed to extract text from image');
        }
    }
};
