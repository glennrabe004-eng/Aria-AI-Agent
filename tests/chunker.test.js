import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SentenceChunker, rankBrowserVoices, isFemaleVoice, isMaleVoice } from '../public/app.js';
import { createServer } from '../server.js';
import { setDataDir } from '../lib/store.js';

test('SentenceChunker splits first chunk early on comma once >= 20 chars, then requires full sentences', () => {
  const chunker = new SentenceChunker({ firstChunkMinChars: 20, firstChunkMaxChars: 40 });

  assert.deepEqual(chunker.push('Well, '), []);
  const first = chunker.push('in Manila right now, it is 29 degrees Celsius. ');
  assert.equal(first[0], 'Well, in Manila right now,');
  assert.equal(first[1], 'it is 29 degrees Celsius.');

  assert.deepEqual(chunker.push('Later tonight, expect light breezes, '), []);
  const next = chunker.push('and clear skies. ');
  assert.deepEqual(next, ['Later tonight, expect light breezes, and clear skies.']);
  assert.deepEqual(chunker.flush(), []);
});

test('SentenceChunker never splits on decimals, abbreviations, or clock times', () => {
  const chunker = new SentenceChunker();
  const tokens = [
    'Dr. ',
    'Banner ',
    'arrived ',
    'at ',
    '10:30 ',
    'PM ',
    'with ',
    '3.5 ',
    'liters, ',
    'e.g. ',
    'plasma. ',
    'Ready now',
  ];

  const chunks = [];
  for (const t of tokens) chunks.push(...chunker.push(t));
  chunks.push(...chunker.flush());

  assert.equal(chunks[0], 'Dr. Banner arrived at 10:30 PM with 3.5 liters,');
  assert.equal(chunks[1], 'e.g. plasma.');
  assert.equal(chunks[2], 'Ready now');
});

test('Aria Voice: female voice prioritization and male voice penalization', () => {
  // 1. Classification
  assert.equal(isFemaleVoice('Microsoft Aria Online (Natural) - English (United States)'), true);
  assert.equal(isFemaleVoice('Microsoft Jenny Online (Natural) - English (United States)'), true);
  assert.equal(isFemaleVoice('Google US English'), true);
  assert.equal(isFemaleVoice('Google UK English Female'), true);
  assert.equal(isFemaleVoice('Samantha'), true);
  assert.equal(isFemaleVoice('Microsoft Zira Desktop - English (United States)'), true);

  assert.equal(isMaleVoice('Microsoft David Desktop - English (United States)'), true);
  assert.equal(isMaleVoice('Microsoft Mark Desktop - English (United States)'), true);
  assert.equal(isMaleVoice('Microsoft Ryan Online (Natural) - English (United States)'), true);
  assert.equal(isMaleVoice('Daniel'), true);
  assert.equal(isMaleVoice('Google UK English Male'), true);

  assert.equal(isFemaleVoice('Microsoft David Desktop - English (United States)'), false);
  assert.equal(isFemaleVoice('Microsoft Ryan Online (Natural) - English (United States)'), false);

  // 2. Ranking
  const sampleVoices = [
    { name: 'Microsoft David Desktop - English (United States)', lang: 'en-US', voiceURI: 'david' },
    { name: 'Microsoft Ryan Online (Natural) - English (United States)', lang: 'en-US', voiceURI: 'ryan' },
    { name: 'Microsoft Jenny Online (Natural) - English (United States)', lang: 'en-US', voiceURI: 'jenny' },
    { name: 'Microsoft Aria Online (Natural) - English (United States)', lang: 'en-US', voiceURI: 'aria' },
    { name: 'Google US English', lang: 'en-US', voiceURI: 'google-us' },
  ];

  const ranked = rankBrowserVoices(sampleVoices);
  // Microsoft Aria Online (Natural) MUST be #1
  assert.equal(ranked[0].voiceURI, 'aria');
  // Jenny and Google US English follow
  assert.equal(ranked[1].voiceURI, 'jenny');
  assert.equal(ranked[2].voiceURI, 'google-us');
  // Male voices (ryan, david) must be relegated to the end
  assert.ok(ranked.findIndex((v) => v.voiceURI === 'ryan') > 2);
  assert.ok(ranked.findIndex((v) => v.voiceURI === 'david') > 2);
});

test('Server smoke test: health, config (no secrets), SSE tools, memory & confirmation gate', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-smoke-'));
  setDataDir(tmpDir);

  const server = createServer({ startScheduler: false });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    const healthRes = await fetch(`${base}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.status, 'ok');
    assert.equal(health.phase, 1);

    const cfgRes = await fetch(`${base}/api/config`);
    assert.equal(cfgRes.status, 200);
    const cfgText = await cfgRes.text();
    assert.doesNotMatch(cfgText, /API_KEY/i);

    const chatRes = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: 'smoke-session',
        provider: 'demo',
        message: "What's a 15 percent tip on 84 dollars for 3 people?",
      }),
    });
    assert.equal(chatRes.status, 200);
    const sse = await chatRes.text();
    assert.match(sse, /event: tool_start/);
    assert.match(sse, /"name":"calculate_tip"/);
    assert.match(sse, /event: tool_result/);
    assert.match(sse, /"perPerson":32\.2/);
    assert.match(sse, /event: token/);
    assert.match(sse, /event: done/);

    // Verify remember saves to structured memory.json
    const remRes = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: 'smoke-session',
        provider: 'demo',
        message: 'Remember that I love espresso',
      }),
    });
    const remSse = await remRes.text();
    assert.match(remSse, /"name":"remember"/);

    const memRes = await fetch(`${base}/api/memory`);
    const { memory } = await memRes.json();
    assert.ok(memory.facts.some((m) => m.text.toLowerCase().includes('espresso')));

    // Verify forget triggers confirmation gate first (does NOT delete until confirmed)
    const forgetRes = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: 'smoke-session',
        provider: 'demo',
        message: 'Forget espresso',
      }),
    });
    const forgetSse = await forgetRes.text();
    assert.match(forgetSse, /event: confirmation_required/);

    // Still present before confirmation
    const stillThere = await (await fetch(`${base}/api/memory`)).json();
    assert.ok(stillThere.memory.facts.some((m) => m.text.toLowerCase().includes('espresso')));

    // Explicit voice confirmation executes deletion
    const confirmRes = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: 'smoke-session',
        provider: 'demo',
        message: 'Yes, go ahead',
      }),
    });
    const confirmSse = await confirmRes.text();
    assert.match(confirmSse, /event: confirmation_resolved/);
    assert.match(confirmSse, /"approved":true/);

    const afterDelete = await (await fetch(`${base}/api/memory`)).json();
    assert.ok(!afterDelete.memory.facts.some((m) => m.text.toLowerCase().includes('espresso')));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    setDataDir(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
