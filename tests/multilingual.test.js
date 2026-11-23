import test from 'node:test';
import assert from 'node:assert/strict';

import { buildSystemPrompt } from '../server.js';
import { rankBrowserVoices } from '../public/app.js';

test('Multilingual: buildSystemPrompt embeds language requirements for non-English selections', () => {
  const enPrompt = buildSystemPrompt('Hello Aria', 'none', 'en-US');
  assert.ok(!enPrompt.includes('LANGUAGE REQUIREMENT'));

  const filPrompt = buildSystemPrompt('Kumusta Aria', 'none', 'fil-PH');
  assert.ok(filPrompt.includes('LANGUAGE REQUIREMENT'));
  assert.ok(filPrompt.includes('Filipino / Tagalog'));

  const esPrompt = buildSystemPrompt('Hola Aria', 'none', 'es-ES');
  assert.ok(esPrompt.includes('LANGUAGE REQUIREMENT'));
  assert.ok(esPrompt.includes('Spanish'));

  const jaPrompt = buildSystemPrompt('Konnichiwa', 'none', 'ja-JP');
  assert.ok(jaPrompt.includes('LANGUAGE REQUIREMENT'));
  assert.ok(jaPrompt.includes('Japanese'));
});

test('Multilingual: rankBrowserVoices ranks target language voices highest', () => {
  const voices = [
    { name: 'Microsoft David Desktop - English (United States)', lang: 'en-US' },
    { name: 'Microsoft Zira Desktop - English (United States)', lang: 'en-US' },
    { name: 'Microsoft Rosa Online (Natural) - Spanish (Spain)', lang: 'es-ES' },
    { name: 'Google Filipino', lang: 'fil-PH' },
    { name: 'Microsoft Nanami Online (Natural) - Japanese (Japan)', lang: 'ja-JP' },
  ];

  const spanishRanked = rankBrowserVoices(voices, 'es-ES');
  assert.equal(spanishRanked[0].lang, 'es-ES');

  const filipinoRanked = rankBrowserVoices(voices, 'fil-PH');
  assert.equal(filipinoRanked[0].lang, 'fil-PH');

  const japaneseRanked = rankBrowserVoices(voices, 'ja-JP');
  assert.equal(japaneseRanked[0].lang, 'ja-JP');
});
