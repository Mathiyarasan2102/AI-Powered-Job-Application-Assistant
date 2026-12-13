const fs = require('fs');
const { PDFParse } = require('pdf-parse');

module.exports = {
    async extractTextFromPDF(filePath) {
        let parser = null;
        try {
            const dataBuffer = fs.readFileSync(filePath);
            parser = new PDFParse(new Uint8Array(dataBuffer));
            await parser.load();
            const result = await parser.getText();
            const pdfText = result.text || '';

            if (pdfText && pdfText.trim().length >= 20) {
                return pdfText;
            }

            console.warn('pdf-parse returned minimal text; PDF may be image-based (scanned).');
            return pdfText;
        } catch (err) {
            console.error('pdf-parse error:', err.message);
            throw new Error('Could not extract text from PDF. The file may be image-based (scanned) or empty. Try Manual Entry instead.');
        } finally {
            try { if (parser && typeof parser.destroy === 'function') await parser.destroy(); } catch {}
        }
    }
};
