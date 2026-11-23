import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  sanitizeHttpUrl,
  sanitizeToolArgs,
  containsSecret,
  validateImagePrompt,
  classifyConfirmationSpeech,
} from '../lib/safety.js';
import { parseNaturalDateTime, resolveDateRange } from '../lib/time-parser.js';
import { setDataDir, readMemoryStore, writeMemoryStore, readReminders, readEvents } from '../lib/store.js';
import { ProactiveScheduler } from '../lib/scheduler.js';
import { executeRegisteredTool, getActiveToolSchemas } from '../tools/registry.js';
import { selectRelevantMemoryContext } from '../tools/memory.js';
import { createServer } from '../server.js';

function withTempDataDir(fn) {
  return async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-p1-'));
    setDataDir(dir);
    try {
      await fn(dir);
    } finally {
      setDataDir(null);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

test('Safety: URL scheme whitelist rejects javascript:, data:, and file: URLs', () => {
  assert.equal(sanitizeHttpUrl('https://www.bbc.com/news'), 'https://www.bbc.com/news');
  assert.equal(sanitizeHttpUrl('http://example.com/path'), 'http://example.com/path');
  assert.equal(sanitizeHttpUrl('javascript:alert(1)'), null);
  assert.equal(sanitizeHttpUrl('file:///etc/passwd'), null);
  assert.equal(sanitizeHttpUrl('data:text/html,<h1>x</h1>'), null);
  assert.equal(sanitizeHttpUrl('not a url'), null);
});

test('Safety: secret detector blocks passwords, API keys, and payment numbers', () => {
  assert.equal(containsSecret('My password is superSecret123'), true);
  assert.equal(containsSecret('Save my key sk-proj-1234567890abcdef123456'), true);
  assert.equal(containsSecret('My pin is 4920'), true);
  assert.equal(containsSecret('I enjoy pour-over coffee in the morning'), false);
});

test('Safety: image prompt validation enforces length and refuses unsafe categories', () => {
  assert.equal(validateImagePrompt('hi').ok, false);
  assert.equal(validateImagePrompt('a'.repeat(1050)).ok, false);
  assert.equal(validateImagePrompt('A serene mountain lake at dawn in watercolor').ok, true);
  assert.equal(validateImagePrompt('nude minor child photo').ok, false);
  assert.equal(validateImagePrompt('Create a deepfake photo of a politician').ok, false);
  assert.equal(validateImagePrompt('Graphic violence and decapitation gore scene').ok, false);
});

test('Confirmation speech classifier handles explicit yes/no and rejects ambiguous speech', () => {
  assert.equal(classifyConfirmationSpeech('yes'), 'confirm');
  assert.equal(classifyConfirmationSpeech('Go ahead.'), 'confirm');
  assert.equal(classifyConfirmationSpeech('Open it!'), 'confirm');
  assert.equal(classifyConfirmationSpeech('Not now'), 'deny');
  assert.equal(classifyConfirmationSpeech('Cancel'), 'deny');
  assert.equal(classifyConfirmationSpeech('maybe later I guess'), 'ambiguous');
  assert.equal(classifyConfirmationSpeech('hmm'), 'ambiguous');
});

test('Natural time parser handles "at 6", "tomorrow morning", relative durations, and timezones', () => {
  // Reference: 2026-11-22 10:00:00 in Asia/Manila (+08:00) -> 02:00:00Z
  const refNow = new Date('2026-11-22T02:00:00.000Z');
  const tz = 'Asia/Manila';

  const rel = parseNaturalDateTime('in 15 minutes', tz, refNow);
  assert.equal(rel.ok, true);
  assert.equal(rel.date.getTime() - refNow.getTime(), 15 * 60_000);

  const atSix = parseNaturalDateTime('at 6', tz, refNow);
  assert.equal(atSix.ok, true);
  // 10 AM already passed 6 AM -> smartly picks 6 PM same day in Asia/Manila (10:00Z)
  assert.equal(atSix.date.toISOString(), '2026-11-22T10:00:00.000Z');
  assert.match(atSix.spoken, /today at 6:00 PM/i);

  const tomMorning = parseNaturalDateTime('tomorrow morning', tz, refNow);
  assert.equal(tomMorning.ok, true);
  // Tomorrow 9:00 AM Asia/Manila -> 2026-11-23T01:00:00.000Z
  assert.equal(tomMorning.date.toISOString(), '2026-11-23T01:00:00.000Z');
  assert.match(tomMorning.spoken, /tomorrow at 9:00 AM/i);

  const bad = parseNaturalDateTime('blorp gibberish', tz, refNow);
  assert.equal(bad.ok, false);

  const range = resolveDateRange('today', tz, refNow);
  assert.equal(range.label, 'today');
  assert.equal(range.endMs - range.startMs, 86_400_000);
});

test(
  'Tool Registry: routing, argument validation, feature toggles, and secret rejection',
  withTempDataDir(async () => {
    // Unknown tool
    const unknown = await executeRegisteredTool('nonexistent_tool', {});
    assert.equal(unknown.ok, false);

    // Missing required argument validation
    const badTip = await executeRegisteredTool('calculate_tip', { bill: 50 });
    assert.equal(badTip.ok, false);
    assert.match(badTip.data.error, /percent/i);

    // Feature toggle disables tool
    const disabled = await executeRegisteredTool(
      'remember',
      { text: 'I like jazz', category: 'preference' },
      { features: { memory: false } }
    );
    assert.equal(disabled.ok, false);
    assert.equal(disabled.data.featureDisabled, true);

    const filteredSchemas = getActiveToolSchemas({ memory: false, reminders: true, web_search: false, image_generation: false, utilities: false });
    assert.ok(filteredSchemas.every((s) => !['remember', 'web_search', 'generate_image'].includes(s.name)));
    assert.ok(filteredSchemas.some((s) => s.name === 'set_reminder'));

    // Secret rejection in remember tool
    const secretAttempt = await executeRegisteredTool('remember', {
      text: 'My bank password is hunter2',
      category: 'fact',
    });
    assert.equal(secretAttempt.ok, false);
    assert.equal(secretAttempt.data.blockedSecret, true);

    // Argument sanitization strips control chars
    const sanitized = sanitizeToolArgs({ text: 'hello\u0000\u0007 world', extra: 42 });
    assert.equal(sanitized.text, 'hello world');
    assert.equal(sanitized.extra, 42);
  })
);

test(
  'Long-Term Memory: structured store, relevance top-10 ranking, and profile overwrite confirmation',
  withTempDataDir(async () => {
    // Store 15 facts + 1 targeted Mars fact
    for (let i = 1; i <= 15; i += 1) {
      await executeRegisteredTool('remember', { text: `Routine hobby number ${i}`, category: 'fact' });
    }
    await executeRegisteredTool('remember', { text: 'Building a Mars rover telemetry dashboard', category: 'fact' });
    await executeRegisteredTool('remember', { category: 'profile', profileField: 'name', profileValue: 'Glenn' });

    const ranked = selectRelevantMemoryContext('Tell me about my Mars rover project', 10);
    assert.equal(ranked.profile.name, 'Glenn');
    assert.equal(ranked.topItems.length, 10);
    assert.match(ranked.topItems[0].text, /Mars rover/i);

    // Overwriting existing profile name requires confirmation
    const session = { pendingConfirmation: null };
    const overwrite = await executeRegisteredTool(
      'remember',
      { category: 'profile', profileField: 'name', profileValue: 'Alex' },
      { session }
    );
    assert.ok(overwrite.pendingConfirmation);
    assert.equal(readMemoryStore().profile.name, 'Glenn');

    // Confirming executes the update
    const confirmed = await executeRegisteredTool(
      'remember',
      overwrite.pendingConfirmation.args,
      { session, bypassConfirmation: true }
    );
    assert.equal(confirmed.ok, true);
    assert.equal(readMemoryStore().profile.name, 'Alex');
  })
);

test(
  'Reminders, Calendar & Proactive Scheduler: sets items, cancels only after confirm, and fires due items',
  withTempDataDir(async () => {
    const store = readMemoryStore();
    store.profile.timezone = 'UTC';
    writeMemoryStore(store);

    const setRes = await executeRegisteredTool('set_reminder', {
      text: 'Take vitamins',
      datetime: '2026-11-22T12:00:00Z',
    });
    assert.equal(setRes.ok, true);
    assert.equal(readReminders().length, 1);

    const evtRes = await executeRegisteredTool('add_event', {
      title: 'Design sync',
      datetime: '2026-11-22T12:00:30Z',
    });
    assert.equal(evtRes.ok, true);
    assert.equal(readEvents().length, 1);

    // Scheduler tick at 12:00:05Z should trigger both the due reminder and imminent event
    const scheduler = new ProactiveScheduler({ intervalMs: 30_000 });
    const fired = scheduler.tick(new Date('2026-11-22T12:00:05Z'));
    assert.equal(fired.length, 2);
    assert.ok(fired.some((n) => n.kind === 'reminder_due' && n.text === 'Take vitamins'));
    assert.ok(fired.some((n) => n.kind === 'event_due' && n.title === 'Design sync'));

    // Second tick should NOT double-fire
    const secondTick = scheduler.tick(new Date('2026-11-22T12:00:35Z'));
    assert.equal(secondTick.length, 0);

    // Cancel reminder requires confirmation
    await executeRegisteredTool('set_reminder', { text: 'Call dentist', datetime: '2027-01-01T10:00:00Z' });
    const session = { pendingConfirmation: null };
    const cancelGate = await executeRegisteredTool('cancel_reminder', { query: 'dentist' }, { session });
    assert.ok(cancelGate.pendingConfirmation);
    assert.ok(readReminders().some((r) => r.text === 'Call dentist'));
  })
);

test(
  'HTTP API: open_link confirmation via button, /api/image validation, and Privacy Forget Everything',
  withTempDataDir(async () => {
    const server = createServer({ startScheduler: false });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;

    try {
      // 1. open_link blocks javascript: URLs even with bypass
      const badLink = await executeRegisteredTool('open_link', { url: 'javascript:alert(1)' }, { bypassConfirmation: true });
      assert.equal(badLink.ok, false);

      // 2. open_link requires confirmation for valid https URL
      const session = { pendingConfirmation: null };
      const linkGate = await executeRegisteredTool('open_link', { url: 'https://en.wikipedia.org/', siteName: 'Wikipedia' }, { session });
      assert.ok(linkGate.pendingConfirmation);
      assert.equal(linkGate.pendingConfirmation.actionLabel, 'Open');

      // 3. POST /api/image rejects unsafe prompt with 400
      const unsafeImg = await fetch(`${base}/api/image`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: 'Create a deepfake photo of a real person politician' }),
      });
      assert.equal(unsafeImg.status, 400);

      // 4. Privacy: POST /api/data/delete requires confirmed: true
      await fetch(`${base}/api/memory/item`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'fact', text: 'Plays acoustic guitar' }),
      });

      const unconfirmedDel = await fetch(`${base}/api/data/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: 'all', confirmed: false }),
      });
      assert.equal(unconfirmedDel.status, 400);

      const confirmedDel = await fetch(`${base}/api/data/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: 'all', confirmed: true }),
      });
      assert.equal(confirmedDel.status, 200);
      const after = await (await fetch(`${base}/api/data`)).json();
      assert.equal(after.memory.facts.length, 0);
      assert.equal(after.reminders.length, 0);
      assert.equal(after.events.length, 0);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  })
);
