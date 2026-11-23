import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  getCostConfig,
  getOutputTokenLimit,
  trimHistory,
  trimMemoryContext,
  sanitizeAndCapInput,
  truncateToolResult,
  estimateTokens,
  SlidingRateLimiter,
  setUsageDataDir,
  readUsageStore,
  writeUsageStore,
  recordUsage,
  isBudgetExceeded,
  isTtsBudgetExceeded,
  isImageLimitExceeded,
  getUsageSummary,
  verifyAccessCode,
  checkRequestAuth,
  LruTtlCache,
  isStatelessFactual,
  SseConcurrencyTracker,
} from '../lib/cost-guard.js';

test('Cost Guard: Token limit determines short vs detailed based on prompt trigger', () => {
  const cfg = { maxOutputTokensShort: 200, maxOutputTokensDetailed: 500 };
  assert.equal(getOutputTokenLimit('What is the weather in Tokyo?', cfg), 200);
  assert.equal(getOutputTokenLimit('Please explain quantum computing in detail', cfg), 500);
  assert.equal(getOutputTokenLimit('Tell me more about black holes', cfg), 500);
  assert.equal(getOutputTokenLimit('Do a deep dive on photosynthesis', cfg), 500);
});

test('Cost Guard: History trimming retains only the most recent N turns', () => {
  const history = [
    { role: 'user', content: 'Turn 1' },
    { role: 'assistant', content: 'Reply 1' },
    { role: 'user', content: 'Turn 2' },
    { role: 'assistant', content: 'Reply 2' },
    { role: 'user', content: 'Turn 3' },
    { role: 'assistant', content: 'Reply 3' },
    { role: 'user', content: 'Turn 4' },
    { role: 'assistant', content: 'Reply 4' },
    { role: 'user', content: 'Turn 5' },
    { role: 'assistant', content: 'Reply 5' },
  ];
  const trimmed = trimHistory(history, 4);
  assert.equal(trimmed.length, 4);
  assert.equal(trimmed[0].content, 'Turn 4');
  assert.equal(trimmed[3].content, 'Reply 5');
});

test('Cost Guard: Memory trimming caps both facts count and character length', () => {
  const store = {
    facts: [
      { text: 'Loves iced pour-over coffee from Ethiopia', updatedAt: Date.now() - 10_000 },
      { text: 'Prefers dark mode on all screens', updatedAt: Date.now() - 20_000 },
      { text: 'Working on Project Antigravity AI assistant', updatedAt: Date.now() - 30_000 },
      { text: 'Has a golden retriever named Max', updatedAt: Date.now() - 40_000 },
      { text: 'Enjoys long cycling trips on weekends', updatedAt: Date.now() - 50_000 },
    ],
    preferences: [
      { text: 'Prefers concise short replies with no markdown', updatedAt: Date.now() - 60_000 },
    ],
    people: [
      { name: 'Sarah', relationship: 'sister', notes: 'birthday in June', updatedAt: Date.now() - 70_000 },
    ],
  };

  // Keyword match priority
  const resCoffee = trimMemoryContext(store, 'Tell me about coffee places', 3, 500);
  assert.ok(resCoffee.facts.length <= 3);
  assert.equal(resCoffee.facts[0].text, 'Loves iced pour-over coffee from Ethiopia');

  // Hard character cap
  const tightCap = trimMemoryContext(store, 'everything', 8, 80);
  assert.ok(tightCap.totalChars <= 80);
});

test('Cost Guard: Input sanitization and hard character truncation', () => {
  const shortInput = sanitizeAndCapInput('Hello Aria', 500);
  assert.equal(shortInput.truncated, false);
  assert.equal(shortInput.message, 'Hello Aria');

  const longInput = sanitizeAndCapInput('A'.repeat(600), 500);
  assert.equal(longInput.truncated, true);
  assert.equal(longInput.message.length, 500);
});

test('Cost Guard: Tool result truncation caps search results to 3 with short snippets', () => {
  const bigResults = {
    results: [
      { siteName: 'Site 1', title: 'T1', url: 'https://1.com', snippet: 'S'.repeat(300) },
      { siteName: 'Site 2', title: 'T2', url: 'https://2.com', snippet: 'S'.repeat(300) },
      { siteName: 'Site 3', title: 'T3', url: 'https://3.com', snippet: 'S'.repeat(300) },
      { siteName: 'Site 4', title: 'T4', url: 'https://4.com', snippet: 'S'.repeat(300) },
      { siteName: 'Site 5', title: 'T5', url: 'https://5.com', snippet: 'S'.repeat(300) },
    ],
  };
  const truncated = truncateToolResult('web_search', bigResults);
  assert.equal(truncated.results.length, 3);
  assert.ok(truncated.results[0].snippet.length <= 180);
});

test('Cost Guard: Sliding window rate limiter enforces per-route caps and reports retry-after', () => {
  const limiter = new SlidingRateLimiter({ windowMs: 2000 });
  const ip = '192.168.1.100';

  for (let i = 0; i < 3; i += 1) {
    const chk = limiter.check(`${ip}:chat`, 3);
    assert.equal(chk.allowed, true);
  }

  const blocked = limiter.check(`${ip}:chat`, 3);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec >= 1);
});

test('Cost Guard: Daily usage tracking, persistence, and budget exhaustion check', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-usage-test-'));
  setUsageDataDir(tmpDir);

  try {
    recordUsage({
      ip: '10.0.0.1',
      tokensIn: 100,
      tokensOut: 200,
      ttsChars: 50,
      images: 1,
      provider: 'gemini',
      model: 'gemini-3.8-flash',
      timezone: 'UTC',
    });

    const summary = getUsageSummary('10.0.0.1', {
      dailyTokenBudget: 500,
      dailyTokenBudgetPerIp: 400,
      dailyTtsCharBudget: 200,
      dailyImageLimit: 5,
      timezone: 'UTC',
    });

    assert.equal(summary.global.tokens, 300);
    assert.equal(summary.ip.tokens, 300);
    assert.equal(summary.ip.images, 1);

    // Below budget
    const check1 = isBudgetExceeded('10.0.0.1', { dailyTokenBudget: 500, dailyTokenBudgetPerIp: 400, timezone: 'UTC' });
    assert.equal(check1.exceeded, false);

    // Exceed budget
    recordUsage({ ip: '10.0.0.1', tokensIn: 200, tokensOut: 100, timezone: 'UTC' });
    const check2 = isBudgetExceeded('10.0.0.1', { dailyTokenBudget: 500, dailyTokenBudgetPerIp: 400, timezone: 'UTC' });
    assert.equal(check2.exceeded, true);
    assert.match(check2.reason, /budget reached/i);
  } finally {
    setUsageDataDir(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Cost Guard: Access code timing-safe verification and request auth check', () => {
  assert.equal(verifyAccessCode('secret123', 'secret123'), true);
  assert.equal(verifyAccessCode('wrongpass', 'secret123'), false);
  assert.equal(verifyAccessCode('', 'secret123'), false);

  // When no code configured, all pass
  assert.equal(checkRequestAuth({ headers: {} }, { accessCode: '' }).authorized, true);

  // When code is set, requires Bearer or cookie
  const cfg = { accessCode: 'my-pass-99' };
  assert.equal(checkRequestAuth({ headers: {} }, cfg).authorized, false);
  assert.equal(checkRequestAuth({ headers: { authorization: 'Bearer my-pass-99' } }, cfg).authorized, true);
  assert.equal(checkRequestAuth({ headers: { cookie: 'aria_access=my-pass-99' } }, cfg).authorized, true);
  assert.equal(checkRequestAuth({ headers: { authorization: 'Bearer wrong' } }, cfg).authorized, false);
});

test('Cost Guard: LRU TTL Cache evicts expired items and respects maxEntries', () => {
  const cache = new LruTtlCache({ maxEntries: 2, ttlMs: 100 });
  cache.set('a', 1);
  cache.set('b', 2);
  assert.equal(cache.get('a'), 1);

  // Exceed maxEntries: 'b' was accessed least recently, 'a' was refreshed
  cache.set('c', 3);
  assert.equal(cache.get('b'), null); // Evicted
  assert.equal(cache.get('a'), 1);
  assert.equal(cache.get('c'), 3);
});

test('Cost Guard: isStatelessFactual identifies general knowledge and rejects personal queries', () => {
  assert.equal(isStatelessFactual('What is the capital of Canada?'), true);
  assert.equal(isStatelessFactual('Who was the first president of the United States?'), true);
  assert.equal(isStatelessFactual('Define photosynthesis in biology'), true);

  // Personal or stateful queries must NEVER be cached
  assert.equal(isStatelessFactual('What is my favorite coffee?'), false);
  assert.equal(isStatelessFactual('Remember that I like apples'), false);
  assert.equal(isStatelessFactual('Open Notepad on my desktop'), false);
  assert.equal(isStatelessFactual('Remind me tomorrow at 9am'), false);
});

test('Cost Guard: SSE Concurrency tracker limits open streams per IP', () => {
  const tracker = new SseConcurrencyTracker({ maxPerIp: 2 });
  assert.equal(tracker.acquire('1.1.1.1'), true);
  assert.equal(tracker.acquire('1.1.1.1'), true);
  assert.equal(tracker.acquire('1.1.1.1'), false); // Exceeded 2

  tracker.release('1.1.1.1');
  assert.equal(tracker.acquire('1.1.1.1'), true); // Now 2 again
});
