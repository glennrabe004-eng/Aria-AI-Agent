import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeForSpeech } from '../public/app.js';

test('strips markdown headers, bold/italic, bullets, numbered lists, links, code, and URLs', () => {
  const input = [
    '## Briefing',
    '- Check **flight systems** and _diagnostics_',
    '1. Visit [Stark Docs](https://example.com/docs) or https://example.org/raw',
    'Use `arc_check()` now.',
    '```js\nconsole.log("hidden");\n```',
  ].join('\n');

  const out = sanitizeForSpeech(input);
  assert.equal(out, 'Briefing Check flight systems and diagnostics Visit Stark Docs or Use arc_check() now.');
});

test('converts temperatures, percentages, speed units, currency, and times to spoken words', () => {
  assert.equal(sanitizeForSpeech('It is 24°C and 72°F today.'), 'It is 24 degrees Celsius and 72 degrees Fahrenheit today.');
  assert.equal(sanitizeForSpeech('Humidity is 65% with 18 km/h winds.'), 'Humidity is 65 percent with 18 kilometers per hour winds.');
  assert.equal(sanitizeForSpeech('The split is $5.50 per person on $84.00.'), 'The split is 5 dollars 50 cents per person on 84 dollars.');
  assert.equal(sanitizeForSpeech('Total is $1.01 or $1.'), 'Total is 1 dollar 1 cent or 1 dollar.');
  assert.equal(sanitizeForSpeech('Meet at 3:30 PM, 10:00 AM, and 9:05 PM.'), 'Meet at 3 30 PM, 10 AM, and 9 oh 5 PM.');
});

test('expands common abbreviations and strips emojis and stray symbols', () => {
  const out = sanitizeForSpeech('Dr. Banner & Mr. Stark (e.g., vs. Ultron, etc.) 🚀✨ | #1');
  assert.equal(out, 'Doctor Banner and Mister Stark (for example versus Ultron, et cetera) 1');
});

test('handles empty and non-string input defensively', () => {
  assert.equal(sanitizeForSpeech(''), '');
  assert.equal(sanitizeForSpeech(null), '');
  assert.equal(sanitizeForSpeech(undefined), '');
});
