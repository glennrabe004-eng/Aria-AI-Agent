import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../server.js';
import { setDataDir } from '../lib/store.js';
import { isBudgetExceeded } from '../lib/cost-guard.js';

/**
 * These tests never touch the network: provider hosts are answered by a fetch mock,
 * everything else (the local test server) goes through the real fetch.
 */
const realFetch = globalThis.fetch;
const FAKE_KEY = 'AIzaSyFAKE-KEY-FOR-TESTS-0123456789abcd';
let providerMode = 'ok'; // 'ok' | 'bad_key' | 'empty'
const providerCalls = [];

function installProviderMock() {
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input?.url || input);
    if (url.includes('generativelanguage.googleapis.com')) {
      const body = init.body ? JSON.parse(init.body) : {};
      const key = init.headers?.['x-goog-api-key'] || '';
      providerCalls.push({ url: url.split('?')[0], maxOutputTokens: body.generationConfig?.maxOutputTokens, key });
      if (providerMode === 'bad_key') {
        return new Response(
          JSON.stringify({ error: { code: 400, message: `API key not valid (${key}). Please pass a valid API key.` } }),
          { status: 400, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes(':streamGenerateContent')) {
        const parts = providerMode === 'empty' ? [] : [{ text: 'Here is a quick joke for you.' }];
        const chunk = {
          candidates: [{ content: { parts, role: 'model' }, finishReason: providerMode === 'empty' ? 'MAX_TOKENS' : 'STOP' }],
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 8 },
        };
        return new Response(`data: ${JSON.stringify(chunk)}\n\n`, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      }
      // generateContent (selftest)
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return realFetch(input, init);
  };
}

async function withServer(fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-provider-'));
  setDataDir(tmpDir);
  installProviderMock();
  const prevKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = FAKE_KEY; // .env (if it has a key) still wins; the mock accepts either
  const server = createServer({ startScheduler: false });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    globalThis.fetch = realFetch;
    providerMode = 'ok';
    delete process.env.DEMO_ONLY;
    delete process.env.DAILY_TOKEN_BUDGET;
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
  }
}

async function chat(base, message) {
  const res = await fetch(`${base}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId: `dbg-${Math.random()}`, provider: 'auto', message }),
  });
  assert.equal(res.status, 200);
  return res.text();
}

test('Regression: isBudgetExceeded returns an object, so a truthy check on it is always wrong', () => {
  const result = isBudgetExceeded('203.0.113.9', { dailyTokenBudget: 0, dailyTokenBudgetPerIp: 0, timezone: 'UTC' });
  assert.equal(typeof result, 'object');
  assert.equal(Boolean(result), true, 'object is truthy even when nothing is exceeded');
  assert.equal(result.exceeded, false);
});

test('With a key present, normal chat uses the real provider, never the demo engine', async () => {
  await withServer(async (base) => {
    providerMode = 'ok';
    const sse = await chat(base, 'Tell me a short joke about computers');
    assert.doesNotMatch(sse, /event: budget_exceeded/);
    assert.doesNotMatch(sse, /offline demo mode/i);
    assert.match(sse, /Here/);
    assert.match(sse, /"provider":"gemini"/);
    assert.ok(providerCalls.length > 0, 'the Gemini endpoint was really called');
    assert.equal(providerCalls.at(-1).maxOutputTokens, 200, 'short token limit is sent with every request');
  });
});

test('Provider failure speaks "AI connection failed", logs status, and never leaks the key or says offline demo', async () => {
  await withServer(async (base) => {
    providerMode = 'bad_key';
    const logged = [];
    const origError = console.error;
    console.error = (...args) => logged.push(args.join(' '));
    let sse;
    try {
      sse = await chat(base, 'Tell me a short joke about robots');
    } finally {
      console.error = origError;
    }
    assert.match(sse, /event: error/);
    assert.match(sse, /AI connection failed/);
    assert.match(sse, /status 400/);
    assert.match(sse, /my AI connection failed/i);
    assert.doesNotMatch(sse, /offline demo mode/i);
    assert.doesNotMatch(sse, /AIzaSyFAKE/);
    assert.ok(!sse.includes(providerCalls.at(-1).key), 'the actual key in use never reaches the client');
    assert.doesNotMatch(sse, /event: token/);

    const line = logged.find((l) => l.includes('[AI ERROR]'));
    assert.ok(line, 'failure was logged');
    assert.match(line, /status=400/);
    assert.match(line, /API key not valid/);
    assert.doesNotMatch(line, /AIzaSyFAKE/);
    assert.ok(!line.includes(providerCalls.at(-1).key), 'the actual key in use never reaches the log');
  });
});

test('A keyed provider that returns empty text is reported as a failure, not silence', async () => {
  await withServer(async (base) => {
    providerMode = 'empty';
    const origError = console.error;
    console.error = () => {};
    let sse;
    try {
      sse = await chat(base, 'Tell me a short joke about cats');
    } finally {
      console.error = origError;
    }
    assert.match(sse, /event: error/);
    assert.match(sse, /empty response/i);
    assert.match(sse, /MAX_TOKENS/);
  });
});

test('/api/config reports active provider, model and whether a switch or budget forces demo', async () => {
  await withServer(async (base) => {
    let cfg = await (await fetch(`${base}/api/config`)).json();
    assert.equal(cfg.activeProvider, 'gemini');
    assert.equal(typeof cfg.model, 'string');
    assert.equal(cfg.keys.gemini, true);
    assert.equal(cfg.forcedDemo.forced, false);
    assert.doesNotMatch(JSON.stringify(cfg), /AIzaSy|API_KEY":"/);

    process.env.DEMO_ONLY = 'true';
    cfg = await (await fetch(`${base}/api/config`)).json();
    assert.equal(cfg.activeProvider, 'demo');
    assert.equal(cfg.forcedDemo.forced, true);
    assert.equal(cfg.forcedDemo.demoOnly, true);
    assert.ok(cfg.forcedDemo.reasons.includes('DEMO_ONLY=true'));
    delete process.env.DEMO_ONLY;

    process.env.DAILY_TOKEN_BUDGET = '1';
    await chat(base, 'Tell me a short joke about dogs'); // records some usage first
    cfg = await (await fetch(`${base}/api/config`)).json();
    assert.equal(cfg.forcedDemo.budgetExceeded, true);
    assert.equal(cfg.forcedDemo.forced, true);
    assert.equal(cfg.activeProvider, 'demo');
  });
});

test('/api/selftest returns ok on success and the real status/error on failure', async () => {
  await withServer(async (base) => {
    providerMode = 'ok';
    const okBody = await (await fetch(`${base}/api/selftest`)).json();
    assert.equal(okBody.ok, true);
    assert.equal(okBody.provider, 'gemini');
    assert.equal(okBody.status, 200);
    assert.equal(providerCalls.at(-1).maxOutputTokens, 5, 'selftest is capped at 5 tokens');

    providerMode = 'bad_key';
    const origError = console.error;
    console.error = () => {};
    let bad;
    try {
      bad = await (await fetch(`${base}/api/selftest`)).json();
    } finally {
      console.error = origError;
    }
    assert.equal(bad.ok, false);
    assert.equal(bad.status, 400);
    assert.match(bad.error, /API key not valid/);
    assert.doesNotMatch(JSON.stringify(bad), /AIzaSyFAKE/);
  });
});
