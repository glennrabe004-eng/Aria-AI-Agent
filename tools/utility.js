/**
 * Utility Tools: calculate_tip, world_time, current_time, dictionary_lookup
 */

import { sanitizeText } from '../lib/safety.js';
import { readMemoryStore } from '../lib/store.js';
import { resolveTimezone } from '../lib/time-parser.js';

const CITY_TIMEZONES = {
  tokyo: 'Asia/Tokyo',
  manila: 'Asia/Manila',
  london: 'Europe/London',
  paris: 'Europe/Paris',
  berlin: 'Europe/Berlin',
  madrid: 'Europe/Madrid',
  rome: 'Europe/Rome',
  dubai: 'Asia/Dubai',
  singapore: 'Asia/Singapore',
  seoul: 'Asia/Seoul',
  sydney: 'Australia/Sydney',
  melbourne: 'Australia/Melbourne',
  auckland: 'Pacific/Auckland',
  mumbai: 'Asia/Kolkata',
  delhi: 'Asia/Kolkata',
  bangkok: 'Asia/Bangkok',
  jakarta: 'Asia/Jakarta',
  taipei: 'Asia/Taipei',
  shanghai: 'Asia/Shanghai',
  beijing: 'Asia/Shanghai',
  'hong kong': 'Asia/Hong_Kong',
  'new york': 'America/New_York',
  boston: 'America/New_York',
  miami: 'America/New_York',
  toronto: 'America/Toronto',
  chicago: 'America/Chicago',
  dallas: 'America/Chicago',
  denver: 'America/Denver',
  'los angeles': 'America/Los_Angeles',
  'san francisco': 'America/Los_Angeles',
  seattle: 'America/Los_Angeles',
  vancouver: 'America/Vancouver',
  honolulu: 'Pacific/Honolulu',
  'sao paulo': 'America/Sao_Paulo',
  cairo: 'Africa/Cairo',
  utc: 'UTC',
  gmt: 'UTC',
};

export const utilityTools = [
  {
    feature: 'utilities',
    icon: 'calc',
    schema: {
      name: 'calculate_tip',
      description: 'Calculate tip amount, total bill, and per-person split.',
      parameters: {
        type: 'object',
        properties: {
          bill: { type: 'number', description: 'Pre-tip bill amount in dollars.' },
          percent: { type: 'number', description: 'Tip percentage, e.g. 15 or 18.' },
          people: { type: 'number', description: 'Number of people splitting the bill (default 1).' },
        },
        required: ['bill', 'percent'],
      },
    },
    async execute(args) {
      const bill = Number(args.bill);
      const percent = Number(args.percent);
      const people = Math.max(1, Math.round(Number(args.people) || 1));
      if (!Number.isFinite(bill) || bill < 0 || !Number.isFinite(percent) || percent < 0) {
        return { ok: false, data: { error: 'Valid bill and tip percentage are required.' } };
      }
      const tip = Math.round(bill * (percent / 100) * 100) / 100;
      const total = Math.round((bill + tip) * 100) / 100;
      const perPerson = Math.round((total / people) * 100) / 100;
      return { ok: true, data: { bill, percent, people, tip, total, perPerson } };
    },
  },
  {
    feature: 'utilities',
    icon: 'clock',
    schema: {
      name: 'world_time',
      description: 'Get the current time and date in another city or IANA timezone.',
      parameters: {
        type: 'object',
        properties: {
          location: { type: 'string', description: 'City name (e.g. "Tokyo", "London") or IANA timezone.' },
        },
        required: ['location'],
      },
    },
    async execute(args) {
      const rawLoc = sanitizeText(args.location || args.timezone || args.city || '', 80);
      if (!rawLoc) return { ok: false, data: { error: 'City or timezone required.' } };
      const mappedTz = CITY_TIMEZONES[rawLoc.toLowerCase()] || rawLoc;
      try {
        const now = new Date();
        const timeStr = new Intl.DateTimeFormat('en-US', {
          timeZone: mappedTz,
          hour: 'numeric',
          minute: '2-digit',
          hour12: true,
        }).format(now);
        const dateStr = new Intl.DateTimeFormat('en-US', {
          timeZone: mappedTz,
          weekday: 'long',
          month: 'long',
          day: 'numeric',
        }).format(now);
        return { ok: true, data: { location: rawLoc, timezone: mappedTz, time: timeStr, date: dateStr } };
      } catch {
        return { ok: false, data: { error: `Unrecognized timezone or city "${rawLoc}".` } };
      }
    },
  },
  {
    feature: 'utilities',
    icon: 'clock',
    schema: {
      name: 'current_time',
      description: 'Get the current local date and time in the user saved timezone.',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
    async execute() {
      const memory = readMemoryStore();
      const tz = resolveTimezone(memory.profile.timezone);
      const now = new Date();
      const timeStr = new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
      }).format(now);
      const dateStr = new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        weekday: 'long',
        month: 'long',
        day: 'numeric',
        year: 'numeric',
      }).format(now);
      return { ok: true, data: { location: memory.profile.city || 'Local', timezone: tz, time: timeStr, date: dateStr } };
    },
  },
  {
    feature: 'utilities',
    icon: 'book',
    schema: {
      name: 'dictionary_lookup',
      description: 'Look up an English word for definition, pronunciation, example sentence, origin, and synonyms.',
      parameters: {
        type: 'object',
        properties: {
          word: { type: 'string', description: 'Single English word to define.' },
        },
        required: ['word'],
      },
    },
    async execute(args) {
      const word = sanitizeText(args.word || '', 64).toLowerCase().replace(/[^a-z'-]/g, '');
      if (!word) return { ok: false, data: { error: 'A word is required.' } };
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 4000);
        const res = await fetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`, {
          headers: { Accept: 'application/json' },
          signal: ctrl.signal,
        });
        clearTimeout(timer);
        if (!res.ok) return { ok: false, data: { error: `No dictionary entry found for "${word}".` } };
        const entries = await res.json();
        const entry = entries[0] || {};
        const meaning = entry.meanings?.[0] || {};
        const defObj = meaning.definitions?.[0] || {};
        const synonyms = [...(meaning.synonyms || []), ...(defObj.synonyms || [])].filter(Boolean).slice(0, 4);
        return {
          ok: true,
          data: {
            word: entry.word || word,
            phonetic: entry.phonetic || entry.phonetics?.find((p) => p.text)?.text || '',
            partOfSpeech: meaning.partOfSpeech || '',
            definition: defObj.definition || '',
            example: defObj.example || '',
            origin: entry.origin || '',
            synonyms,
          },
        };
      } catch {
        return { ok: false, data: { error: `Dictionary lookup for "${word}" is temporarily unreachable.` } };
      }
    },
  },
];
