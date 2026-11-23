/**
 * Phase 1 Tool: Local Calendar (add_event, list_events)
 * Stores events in data/events.json and interprets natural dates/ranges in saved timezone.
 */

import crypto from 'node:crypto';
import { readMemoryStore, readEvents, writeEvents } from '../lib/store.js';
import { sanitizeText } from '../lib/safety.js';
import { parseNaturalDateTime, resolveDateRange, formatSpokenDateTime } from '../lib/time-parser.js';

export const calendarTools = [
  {
    feature: 'reminders',
    icon: 'calendar',
    schema: {
      name: 'add_event',
      description:
        'Add a calendar event with a title and natural or ISO date/time. Confirm the interpreted date and time out loud.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Event title, e.g. "Dentist appointment" or "Team standup".' },
          datetime: { type: 'string', description: 'Start date/time ("tomorrow at 2pm", "Friday at 10am", or ISO string).' },
          durationMinutes: { type: 'number', description: 'Optional duration in minutes (default 60).' },
          notes: { type: 'string', description: 'Optional short note or location.' },
        },
        required: ['title', 'datetime'],
      },
    },
    async execute(args) {
      const title = sanitizeText(args.title || '', 160);
      const rawDt = sanitizeText(args.datetime || '', 120);
      const notes = sanitizeText(args.notes || '', 240);
      const durationMinutes = Math.max(5, Math.min(1440, Math.round(Number(args.durationMinutes) || 60)));

      if (!title) return { ok: false, data: { error: 'Event title is required.' } };
      if (!rawDt) return { ok: false, data: { error: 'Event date and time are required.' } };

      const memory = readMemoryStore();
      const tz = memory.profile.timezone;
      const parsed = parseNaturalDateTime(rawDt, tz);
      if (!parsed.ok) {
        return { ok: false, data: { error: parsed.error } };
      }

      const list = readEvents();
      const entry = {
        id: `evt-${crypto.randomBytes(3).toString('hex')}`,
        title,
        datetime: parsed.iso,
        spokenTime: parsed.spoken,
        durationMinutes,
        notes,
        timezone: parsed.timezone,
        notified: false,
        createdAt: new Date().toISOString(),
      };
      list.push(entry);
      list.sort((a, b) => new Date(a.datetime).getTime() - new Date(b.datetime).getTime());
      writeEvents(list);

      return {
        ok: true,
        data: {
          action: 'add_event',
          event: entry,
          interpretedTime: parsed.spoken,
          timezone: parsed.timezone,
        },
      };
    },
  },
  {
    feature: 'reminders',
    icon: 'calendar',
    schema: {
      name: 'list_events',
      description: 'List scheduled calendar events for a time range ("today", "tomorrow", "this week", "upcoming", or "all").',
      parameters: {
        type: 'object',
        properties: {
          range: {
            type: 'string',
            description: 'Range to inspect: "today", "tomorrow", "this week", "upcoming", or "all".',
          },
        },
      },
    },
    async execute(args) {
      const memory = readMemoryStore();
      const tz = memory.profile.timezone;
      const now = new Date();
      const { startMs, endMs, label } = resolveDateRange(args.range || 'upcoming', tz, now);

      const matched = readEvents()
        .filter((ev) => {
          const t = new Date(ev.datetime).getTime();
          return Number.isFinite(t) && t >= startMs && t < endMs;
        })
        .map((ev) => ({
          ...ev,
          spokenTime: formatSpokenDateTime(new Date(ev.datetime), tz, now),
        }));

      return {
        ok: true,
        data: { range: label, count: matched.length, events: matched },
      };
    },
  },
];
