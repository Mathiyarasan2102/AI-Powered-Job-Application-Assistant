// Unit tests for services/aiService.js with axios stubbed in require.cache.
// Verifies: JSON mode on/off, malformed-JSON rejection, and that provider
// errors / timeouts are bounded by the AI_TIMEOUT_MS budget instead of
// retrying through every model indefinitely.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

process.env.NODE_ENV = 'test';
process.env.AI_PROVIDER = 'openrouter';
process.env.OPENROUTER_API_KEY = 'test-key';
process.env.AI_TIMEOUT_MS = '20000';

let mode = 'ok-json';
const calls = [];

const fakeAxios = {
    post: async (url, data, cfg) => {
        calls.push({ url, data, cfg });
        if (mode === 'provider-error') {
            const e = new Error('boom');
            e.response = { data: { error: { message: 'provider down' } } };
            throw e;
        }
        if (mode === 'timeout') {
            await new Promise((r) => setTimeout(r, cfg.timeout));
            const e = new Error('timeout');
            e.code = 'ECONNABORTED';
            throw e;
        }
        let content;
        if (mode === 'ok-json') content = JSON.stringify({ a: 1 });
        else if (mode === 'invalid-json') content = 'not json {{{';
        else if (mode === 'ok-text') content = 'plain text reply';
        else throw new Error(`unknown mode ${mode}`);
        if (url.includes('openrouter')) {
            return { data: { choices: [{ message: { content } }] } };
        }
        return { data: { message: { content } } }; // Ollama shape
    },
};

const axiosPath = require.resolve('axios', { paths: [path.join(__dirname, '..')] });
require.cache[axiosPath] = { id: axiosPath, filename: axiosPath, loaded: true, exports: fakeAxios };

const aiService = require('../services/aiService');

function reset(m, budgetMs) {
    mode = m;
    calls.length = 0;
    process.env.AI_TIMEOUT_MS = String(budgetMs);
}

test('generateJSON success parses and sends json_object mode with bounded timeout', async () => {
    reset('ok-json', 20000);
    const out = await aiService.generateJSON('prompt', 'system');
    assert.deepEqual(out, { a: 1 });
    assert.ok(calls.length >= 1);
    assert.deepEqual(calls[0].data.response_format, { type: 'json_object' });
    assert.ok(calls[0].cfg.timeout <= 20000, 'axios timeout must be capped by budget');
});

test('generateText sends NO json mode', async () => {
    reset('ok-text', 20000);
    const out = await aiService.generateText('prompt', 'system');
    assert.equal(out, 'plain text reply');
    assert.equal(calls[0].data.response_format, undefined);
});

test('invalid JSON rejects as malformed after retries', async () => {
    reset('invalid-json', 20000);
    await assert.rejects(() => aiService.generateJSON('prompt', 'system'), /malformed JSON/);
}, { timeout: 60000 });

test('provider error rejects within budget (no unbounded retry)', async () => {
    reset('provider-error', 2500);
    const start = Date.now();
    await assert.rejects(() => aiService.generateJSON('prompt', 'system'));
    const elapsed = Date.now() - start;
    assert.ok(elapsed < 15000, `provider-error path took ${elapsed}ms, expected bounded`);
}, { timeout: 60000 });

test('fallback sleeps do not overshoot the budget (504 regression)', async () => {
    // Old code slept a fixed 1500ms after the OpenRouter timeout even
    // with the deadline already blown: ~1s budget still took ~2.1s.
    // Repeated across chains/retries + cold start, that overshoot is
    // what pushed deployed requests past Vercel's 60s cap (504, which
    // browsers then report as a CORS error). Sleeps are now capped at
    // the remaining budget.
    reset('timeout', 1000);
    const start = Date.now();
    await assert.rejects(() => aiService.generateText('prompt', 'system'));
    const elapsed = Date.now() - start;
    assert.ok(elapsed < 1700, `sleep overshoot: took ${elapsed}ms for a 1000ms budget`);
}, { timeout: 60000 });

test('per-piece budgetMs override caps the axios timeout', async () => {
    reset('timeout', 20000);
    await assert.rejects(() => aiService.generateText('prompt', 'system', { budgetMs: 1200 }));
    assert.ok(calls[0].cfg.timeout <= 1200, `timeout ${calls[0].cfg.timeout} exceeds piece budget 1200`);
}, { timeout: 60000 });

test('Ollama provider receives num_predict from maxTokens', async () => {
    reset('ok-json', 20000);
    process.env.AI_PROVIDER = 'ollama';
    try {
        const out = await aiService.generateJSON('prompt', 'system', 1500);
        assert.deepEqual(out, { a: 1 });
        assert.equal(calls[0].data.options?.num_predict, 1500);
    } finally {
        process.env.AI_PROVIDER = 'openrouter';
    }
});

test('timeout mode rejects within budget', async () => {
    reset('timeout', 1500);
    const start = Date.now();
    await assert.rejects(() => aiService.generateText('prompt', 'system'));
    const elapsed = Date.now() - start;
    assert.ok(elapsed < 9000, `timeout path took ${elapsed}ms, expected bounded by 1500ms budget + slack`);
}, { timeout: 60000 });
