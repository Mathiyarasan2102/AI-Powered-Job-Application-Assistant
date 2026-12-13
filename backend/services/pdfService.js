const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { PDFParse } = require('pdf-parse');

// pdfjs needs its CMap / standard-font / WASM assets on disk. pdf-parse does
// not pass those URLs by default ("Ensure that the standardFontDataUrl API
// parameter is provided"), which breaks extraction for PDFs using non-embedded
// or CID fonts — and on Vercel the asset dirs only ship if traced/bundled
// (see includeFiles in vercel.json). Resolve them relative to the installed
// pdfjs-dist and pass file:// URLs; fall back to pdf-parse defaults if the
// package layout is unexpected.
function pdfJsAssetUrls() {
    let pdfjsDir;
    try {
        pdfjsDir = path.dirname(require.resolve('pdfjs-dist/package.json'));
    } catch {
        pdfjsDir = path.join(__dirname, '..', 'node_modules', 'pdfjs-dist');
    }
    const withSlash = (dir) => pathToFileURL(dir.endsWith(path.sep) ? dir : dir + path.sep).href;
    const urls = {};
    const cmaps = path.join(pdfjsDir, 'cmaps');
    const fonts = path.join(pdfjsDir, 'standard_fonts');
    const wasm = path.join(pdfjsDir, 'wasm');
    if (fs.existsSync(cmaps)) urls.cMapUrl = withSlash(cmaps);
    if (fs.existsSync(fonts)) urls.standardFontDataUrl = withSlash(fonts);
    if (fs.existsSync(wasm)) urls.wasmUrl = withSlash(wasm);
    return urls;
}

const ASSET_URLS = pdfJsAssetUrls();

module.exports = {
    async extractTextFromPDF(filePath) {
        let parser = null;
        try {
            const dataBuffer = fs.readFileSync(filePath);
            parser = new PDFParse({ data: new Uint8Array(dataBuffer), ...ASSET_URLS });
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
