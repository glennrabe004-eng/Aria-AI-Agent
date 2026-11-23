import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { setDataDir } from '../lib/store.js';
import { executeRegisteredTool, getActiveToolSchemas } from '../tools/registry.js';
import { generateImageViaProvider, buildPollinationsUrl, friendlyImageError } from '../tools/generate_image.js';
import {
  resolveApp,
  resolveFolder,
  resolveKeyCombo,
  escapeSendKeys,
  sanitizeTypedText,
  sanitizeWindowTitle,
  pointToScreenPixels,
  MAX_TYPE_CHARS,
} from '../lib/desktop.js';
import { parseLocateResponse, toSpokenText, buildLocatePrompt } from '../lib/vision.js';
import { matchFastIntent } from '../lib/fast-intents.js';

function withTempDataDir(fn) {
  return async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-p2-'));
    setDataDir(dir);
    try {
      await fn(dir);
    } finally {
      setDataDir(null);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

/* ------------------------------ Image generation ----------------------------- */

test('Images: Gemini quota error stops immediately and falls back to the free provider', async () => {
  const realFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    const u = String(url);
    calls.push(u);
    if (u.includes('generativelanguage.googleapis.com')) {
      return new Response(JSON.stringify({ error: { message: 'You exceeded your current quota' } }), { status: 429 });
    }
    if (u.includes('image.pollinations.ai')) {
      return new Response(Buffer.alloc(2000, 7), { status: 200, headers: { 'content-type': 'image/jpeg' } });
    }
    throw new Error(`unexpected fetch ${u}`);
  };
  try {
    const out = await generateImageViaProvider({
      prompt: 'a red apple on a table',
      style: 'studio',
      size: 'square',
      config: { geminiKey: 'test-key', imageFallback: true },
    });
    assert.equal(out.ok, true);
    assert.equal(out.data.provider, 'pollinations');
    assert.match(out.data.dataUrl, /^data:image\/jpeg;base64,/);
    // Only ONE Gemini call (no wasteful model hopping on a quota error)
    assert.equal(calls.filter((c) => c.includes('generativelanguage')).length, 1);

    const noFallback = await generateImageViaProvider({
      prompt: 'a red apple on a table',
      config: { geminiKey: 'test-key', imageFallback: false },
    });
    assert.equal(noFallback.ok, false);
    assert.match(noFallback.error, /usage limit/i);
    assert.doesNotMatch(noFallback.error, /generativelanguage|aistudio|quota metric/i);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('Images: Pollinations free-limit response waits once, retries, and speaks a friendly error if it stays blocked', async () => {
  const realFetch = globalThis.fetch;
  let hits = 0;
  globalThis.fetch = async () => {
    hits += 1;
    if (hits === 1) {
      return new Response(
        JSON.stringify({ error: { code: 'FREE_LIMIT', message: 'Free limit reached: 1 image every 45 seconds per IP. Retry after 1s' } }),
        { status: 402, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response(Buffer.alloc(2000, 3), { status: 200, headers: { 'content-type': 'image/jpeg' } });
  };
  try {
    const ok = await generateImageViaProvider({ prompt: 'a blue door in a field', config: { imageFallback: true } });
    assert.equal(ok.ok, true);
    assert.equal(ok.data.provider, 'pollinations');
    assert.equal(hits, 2);

    globalThis.fetch = async () =>
      new Response(JSON.stringify({ error: { code: 'FREE_LIMIT', message: 'Free limit reached. Retry after 40s' } }), {
        status: 402,
        headers: { 'content-type': 'application/json' },
      });
    // Retry-after of 40s would block too long in a unit test, so verify the friendly mapping directly
    assert.match(friendlyImageError('Pollinations: status 402 FREE_LIMIT Free limit reached'), /forty five seconds/i);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('Images: Pollinations URL builder sizes by aspect and friendly errors hide raw details', () => {
  const url = buildPollinationsUrl('a cat', { aspect: '16:9' }, 'flux', 42);
  assert.match(url, /^https:\/\/image\.pollinations\.ai\/prompt\/a%20cat\?/);
  assert.match(url, /width=1024/);
  assert.match(url, /height=576/);
  assert.match(url, /seed=42/);
  assert.match(friendlyImageError('Quota exceeded for metric generate_content_free_tier'), /usage limit/i);
  assert.match(friendlyImageError('something weird'), /couldn't generate/i);
});

/* ------------------------------ Desktop helpers ------------------------------ */

test('Desktop: app, folder and key allow-lists resolve friendly names and reject everything else', () => {
  assert.equal(resolveApp('Notepad').id, 'notepad');
  assert.equal(resolveApp('the Calculator app').id, 'calculator');
  assert.equal(resolveApp('Microsoft Edge').id, 'edge');
  assert.equal(resolveApp('VS Code').id, 'vscode');
  assert.equal(resolveApp('powershell'), null);
  assert.equal(resolveApp('cmd.exe'), null);
  assert.equal(resolveApp('notepad && del *'), null);
  assert.equal(resolveApp(''), null);

  assert.equal(resolveFolder('Downloads').id, 'downloads');
  assert.equal(resolveFolder('my docs').id, 'documents');
  assert.equal(resolveFolder('C:\\Windows\\System32'), null);

  assert.equal(resolveKeyCombo('Enter').code, '{ENTER}');
  assert.equal(resolveKeyCombo('Ctrl + S').code, '^s');
  assert.equal(resolveKeyCombo('paste').id, 'ctrl+v');
  assert.equal(resolveKeyCombo('win+r'), null);
  assert.equal(resolveKeyCombo('ctrl+alt+delete'), null);
});

test('Desktop: SendKeys escaping, text limits and window title sanitizing', () => {
  assert.equal(escapeSendKeys('hello'), 'hello');
  assert.equal(escapeSendKeys('a+b'), 'a{+}b');
  assert.equal(escapeSendKeys('50%'), '50{%}');
  assert.equal(escapeSendKeys('(x)'), '{(}x{)}');
  assert.equal(escapeSendKeys('{ENTER}'), '{{}ENTER{}}');
  assert.equal(escapeSendKeys('line1\nline2'), 'line1{ENTER}line2');
  assert.equal(sanitizeTypedText('x'.repeat(2000)).length, MAX_TYPE_CHARS);
  assert.equal(sanitizeWindowTitle('Note*pad? [1] $x "q"'), 'Notepad 1 x q');
});

test('Desktop: normalized vision points map to real screen pixels and bad points are rejected', () => {
  const screen = { x: 0, y: 0, width: 1920, height: 1080 };
  assert.deepEqual(pointToScreenPixels({ x: 0, y: 0 }, screen), { x: 0, y: 0 });
  assert.deepEqual(pointToScreenPixels({ x: 1000, y: 1000 }, screen), { x: 1919, y: 1079 });
  const mid = pointToScreenPixels({ x: 500, y: 500 }, screen);
  assert.ok(Math.abs(mid.x - 960) <= 1 && Math.abs(mid.y - 540) <= 1);
  assert.equal(pointToScreenPixels({ x: 'abc', y: 5 }, screen), null);
});

test('Vision: locate parsing accepts [y, x] points and rejects malformed or out-of-range answers', () => {
  assert.deepEqual(parseLocateResponse('{"found": true, "point": [250, 750]}'), { found: true, x: 750, y: 250 });
  assert.deepEqual(parseLocateResponse('Sure!\n```json\n{"found":true,"point":[10,20]}\n```'), { found: true, x: 20, y: 10 });
  assert.deepEqual(parseLocateResponse('{"found": false}'), { found: false });
  assert.deepEqual(parseLocateResponse('{"found": true, "point": [5000, 10]}'), { found: false });
  assert.deepEqual(parseLocateResponse('no json here'), { found: false });
  assert.match(buildLocatePrompt('the "Save" button'), /Save/);
});

test('Vision: spoken text strips markdown and links and stays short', () => {
  const t = toSpokenText('**Chrome** is open on https://example.com\n- item one\n- item two');
  assert.doesNotMatch(t, /\*|https?:|^- /m);
  assert.ok(toSpokenText('word. '.repeat(400)).length <= 720);
});

/* ------------------------- Tools: routing & confirmation ---------------------- */

test(
  'Desktop tools are registered, gated by their feature toggles, and every action asks for confirmation first',
  withTempDataDir(async () => {
    process.env.CONFIRM_APP_LAUNCH = 'on'; // opt-in strict mode: even app launches ask first
    try {
    const all = { memory: true, reminders: true, web_search: true, image_generation: true, utilities: true, screen_vision: true, desktop_control: true };
    const names = getActiveToolSchemas(all).map((s) => s.name);
    for (const n of ['look_at_screen', 'click_on_screen', 'open_app', 'open_folder', 'focus_window', 'type_text', 'press_keys']) {
      assert.ok(names.includes(n), `${n} should be registered`);
    }
    const off = getActiveToolSchemas({ ...all, screen_vision: false, desktop_control: false }).map((s) => s.name);
    assert.ok(!off.includes('look_at_screen'));
    assert.ok(!off.includes('open_app'));
    assert.ok(!off.includes('type_text'));

    const cases = [
      ['look_at_screen', { question: 'what error is this?' }, /screenshot/],
      ['click_on_screen', { target: 'the Save button' }, /click on the Save button/],
      ['open_app', { name: 'Notepad' }, /open Notepad/],
      ['open_folder', { name: 'downloads' }, /Downloads folder/],
      ['focus_window', { title: 'Untitled' }, /Untitled/],
      ['type_text', { text: 'hello world' }, /hello world/],
      ['press_keys', { keys: 'ctrl+s' }, /Control S/],
    ];
    for (const [name, args, summary] of cases) {
      const session = { pendingConfirmation: null };
      const res = await executeRegisteredTool(name, args, { session });
      assert.ok(res.pendingConfirmation, `${name} must require confirmation`);
      assert.match(res.pendingConfirmation.summary, summary);
      assert.equal(res.data.pendingConfirmation, true);
      assert.ok(session.pendingConfirmation, `${name} must be stored as pending`);
    }
    } finally {
      delete process.env.CONFIRM_APP_LAUNCH;
    }
  })
);

test(
  'Desktop tools: app, folder and window launches are instant by default, and typing is still gated',
  withTempDataDir(async () => {
    delete process.env.CONFIRM_APP_LAUNCH;
    const calls = [];
    const typed = [];
    const desktopApi = {
      launchApp: async (a) => calls.push(`app:${a.id}`),
      openFolder: async (f) => calls.push(`folder:${f.id}`),
      focusWindow: async (t) => (calls.push(`focus:${t}`), 'Untitled - Notepad'),
      typeText: async (t) => (typed.push(t), { ok: true }),
      pressKey: async () => ({ ok: true }),
      sleep: async () => {},
    };
    const session = { pendingConfirmation: null };

    const app = await executeRegisteredTool('open_app', { name: 'Settings' }, { session, desktopApi });
    assert.equal(app.ok, true);
    assert.equal(app.pendingConfirmation, undefined);
    assert.match(app.data.spoken, /Opened Settings/);

    const folder = await executeRegisteredTool('open_folder', { name: 'downloads' }, { session, desktopApi });
    assert.equal(folder.ok, true);
    assert.match(folder.data.spoken, /Downloads/);

    const win = await executeRegisteredTool('focus_window', { title: 'Notepad' }, { session, desktopApi });
    assert.equal(win.ok, true);

    const both = await executeRegisteredTool('open_app', { name: 'Notepad', thenType: 'hello world' }, { session, desktopApi });
    assert.equal(both.ok, true);
    assert.match(both.data.spoken, /typed/i);
    assert.deepEqual(typed, ['hello world']);

    const secret = await executeRegisteredTool(
      'open_app',
      { name: 'Notepad', thenType: 'my password is hunter2-secret-99' },
      { session, desktopApi }
    );
    assert.equal(secret.ok, false);
    assert.equal(typed.length, 1);

    // Standalone typing and key presses STILL require confirmation
    const typeGate = await executeRegisteredTool('type_text', { text: 'hi' }, { session: { pendingConfirmation: null }, desktopApi });
    assert.ok(typeGate.pendingConfirmation);
    const keyGate = await executeRegisteredTool('press_keys', { keys: 'enter' }, { session: { pendingConfirmation: null }, desktopApi });
    assert.ok(keyGate.pendingConfirmation);
    assert.deepEqual(calls, ['app:settings', 'folder:downloads', 'focus:Notepad', 'app:notepad']);
  })
);

test('Fast path: clear spoken commands route straight to tools, anything else goes to the LLM', () => {
  const f = (m, feats) => matchFastIntent(m, feats);

  assert.deepEqual(f('Open Notepad'), { tool: 'open_app', args: { name: 'notepad' }, label: 'Notepad' });
  assert.equal(f('hey Aria, can you please open the settings app for me').args.name, 'settings');
  assert.equal(f('launch calculator.').args.name, 'calculator');
  assert.equal(f('open youtube').args.name, 'youtube');
  assert.deepEqual(f('open my downloads folder').tool, 'open_folder');
  assert.equal(f('open downloads').args.name, 'downloads');
  assert.equal(f('open notepad and type hello world').args.thenType, 'hello world');
  assert.equal(f('open notepad then write "meeting at 3"').args.thenType, 'meeting at 3');

  assert.equal(f('open powershell'), null);
  assert.equal(f('open cmd'), null);
  assert.equal(f('start a timer for five minutes'), null);
  assert.equal(f('what is the weather'), null);

  const img = f('Generate an image of a cat astronaut in a wide landscape');
  assert.equal(img.tool, 'generate_image');
  assert.match(img.args.prompt, /cat astronaut/);
  assert.equal(img.args.size, 'landscape');
  assert.equal(f('draw a cyberpunk city at night').args.style, 'cyberpunk');
  assert.equal(f('can you create a picture of a red apple please').args.prompt, 'a red apple');
  assert.equal(f('generate an image'), null);
  assert.equal(f('make a reminder to call mom'), null);

  // Disabled features never fast-path
  assert.equal(f('open notepad', { desktop_control: false }), null);
  assert.equal(f('draw a cat', { image_generation: false }), null);
});

test(
  'Desktop tools: only one action may wait for confirmation, and disabled features are refused',
  withTempDataDir(async () => {
    const session = { pendingConfirmation: null };
    const first = await executeRegisteredTool('type_text', { text: 'first' }, { session });
    assert.ok(first.pendingConfirmation);

    const second = await executeRegisteredTool('press_keys', { keys: 'enter' }, { session });
    assert.equal(second.ok, false);
    assert.equal(second.pendingConfirmation, undefined);
    assert.match(second.data.error, /waiting for confirmation/i);
    assert.equal(session.pendingConfirmation.toolName, 'type_text');

    const disabled = await executeRegisteredTool(
      'open_app',
      { name: 'Notepad' },
      { session: { pendingConfirmation: null }, features: { desktop_control: false } }
    );
    assert.equal(disabled.ok, false);
    assert.equal(disabled.data.featureDisabled, true);
  })
);

test(
  'Desktop tools: invalid or unsafe arguments never reach the confirmation card or the OS',
  withTempDataDir(async () => {
    const unsafe = [
      ['open_app', { name: 'powershell' }],
      ['open_app', { name: 'cmd.exe /c calc' }],
      ['open_folder', { name: 'C:\\Windows' }],
      ['press_keys', { keys: 'win+r' }],
      ['type_text', { text: '   ' }],
      ['type_text', { text: 'my password is hunter2-secret-99' }],
      ['click_on_screen', { target: '' }],
    ];
    for (const [name, args] of unsafe) {
      const session = { pendingConfirmation: null };
      const gate = await executeRegisteredTool(name, args, { session });
      // Either rejected by validation, or no confirmation card was created
      assert.ok(!gate.pendingConfirmation, `${name} ${JSON.stringify(args)} must not ask to confirm`);
      assert.equal(gate.ok, false, `${name} ${JSON.stringify(args)} must fail cleanly`);
      assert.equal(session.pendingConfirmation, null);
    }
  })
);
