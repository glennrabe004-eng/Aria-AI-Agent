/**
 * Phase 1 Tool: Reminders (set_reminder, list_reminders, cancel_reminder)
 * Stores items in data/reminders.json and parses natural time using saved timezone.
 * Confirms the interpreted date/time out loud; requires confirmation before canceling.
 */

import crypto from 'node:crypto';
import { readMemoryStore, readReminders, writeReminders } from '../lib/store.js';
import { sanitizeText } from '../lib/safety.js';
import { parseNaturalDateTime, formatSpokenDateTime } from '../lib/time-parser.js';

export const reminderTools = [
  {
    feature: 'reminders',
    icon: 'reminder',
    schema: {
      name: 'set_reminder',
      description:
        'Schedule a reminder at a natural or explicit date/time (e.g. "at 6", "tomorrow morning", "in 20 minutes"). Always confirm the interpreted date and time out loud.',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'What to remind the user about.' },
          datetime: {
            type: 'string',
            description: 'Natural date/time ("at 6", "tomorrow morning", "in 15 minutes") or ISO 8601 timestamp.',
          },
        },
        required: ['text', 'datetime'],
      },
    },
    async execute(args) {
      const text = sanitizeText(args.text || '', 200);
      const rawDt = sanitizeText(args.datetime || '', 120);
      if (!text) return { ok: false, data: { error: 'Reminder text is required.' } };
      if (!rawDt) return { ok: false, data: { error: 'A date or time is required for the reminder.' } };

      const memory = readMemoryStore();
      const tz = memory.profile.timezone;
      const parsed = parseNaturalDateTime(rawDt, tz);
      if (!parsed.ok) {
        return { ok: false, data: { error: parsed.error } };
      }

      const list = readReminders();
      const entry = {
        id: `rem-${crypto.randomBytes(3).toString('hex')}`,
        text,
        datetime: parsed.iso,
        spokenTime: parsed.spoken,
        timezone: parsed.timezone,
        status: 'pending',
        createdAt: new Date().toISOString(),
      };
      list.push(entry);
      list.sort((a, b) => new Date(a.datetime).getTime() - new Date(b.datetime).getTime());
      writeReminders(list);

      return {
        ok: true,
        data: {
          action: 'set_reminder',
          reminder: entry,
          interpretedTime: parsed.spoken,
          timezone: parsed.timezone,
        },
      };
    },
  },
  {
    feature: 'reminders',
    icon: 'reminder',
    schema: {
      name: 'list_reminders',
      description: 'List upcoming pending reminders.',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
    async execute() {
      const memory = readMemoryStore();
      const tz = memory.profile.timezone;
      const now = new Date();
      const pending = readReminders()
        .filter((r) => r.status === 'pending')
        .map((r) => ({
          ...r,
          spokenTime: formatSpokenDateTime(new Date(r.datetime), tz, now),
        }));

      return {
        ok: true,
        data: { count: pending.length, reminders: pending },
      };
    },
  },
  {
    feature: 'reminders',
    icon: 'reminder',
    schema: {
      name: 'cancel_reminder',
      description: 'Cancel and remove a saved reminder. Requires user confirmation before canceling.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Keyword matching the reminder text to cancel.' },
          id: { type: 'string', description: 'Optional exact reminder ID.' },
        },
      },
    },
    needsConfirmation(args) {
      const target = sanitizeText(args.query || args.id || '', 120);
      return {
        summary: `cancel your reminder matching "${target}"`,
        actionLabel: 'Cancel Reminder',
      };
    },
    async execute(args) {
      const query = sanitizeText(args.query || '', 160).toLowerCase();
      const id = sanitizeText(args.id || '', 64);
      if (!query && !id) return { ok: false, data: { error: 'Specify which reminder to cancel.' } };

      const list = readReminders();
      const idx = list.findIndex(
        (r) => r.status === 'pending' && ((id && r.id === id) || (query && r.text.toLowerCase().includes(query)))
      );
      if (idx === -1) {
        return { ok: false, data: { error: `No active reminder matching "${args.query || id}".` } };
      }

      const [removed] = list.splice(idx, 1);
      writeReminders(list);
      return { ok: true, data: { action: 'cancel_reminder', removed } };
    },
  },
];
