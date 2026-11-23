/**
 * Utility Tool: Live Countdown Timer (start_timer)
 */

import crypto from 'node:crypto';
import { sanitizeText } from '../lib/safety.js';

const activeTimers = new Map();

export function getTimersSnapshot() {
  const now = Date.now();
  const list = [];
  for (const [id, t] of activeTimers.entries()) {
    const remainingMs = Math.max(0, t.endsAt - now);
    if (remainingMs === 0 && !t.completed) {
      t.completed = true;
      t.completedAt = now;
    }
    if (t.completed && now - (t.completedAt || t.endsAt) > 30_000) {
      activeTimers.delete(id);
      continue;
    }
    list.push({
      id: t.id,
      label: t.label,
      seconds: t.seconds,
      startedAt: t.startedAt,
      endsAt: t.endsAt,
      remainingMs,
      completed: t.completed,
    });
  }
  return list;
}

export const timerTools = [
  {
    feature: 'utilities',
    icon: 'timer',
    schema: {
      name: 'start_timer',
      description: 'Start a live countdown timer that tracks remaining time and announces when complete.',
      parameters: {
        type: 'object',
        properties: {
          seconds: { type: 'number', description: 'Countdown duration in seconds (1 to 86400).' },
          label: { type: 'string', description: 'Short descriptive label for the timer, e.g. "Tea", "Focus".' },
        },
        required: ['seconds'],
      },
    },
    async execute(args) {
      const seconds = Math.max(1, Math.min(86400, Math.round(Number(args.seconds) || 0)));
      if (!seconds) return { ok: false, data: { error: 'Timer duration in seconds is required.' } };
      const label = sanitizeText(args.label || 'Countdown', 40) || 'Countdown';
      const now = Date.now();
      const timerObj = {
        id: `tmr-${crypto.randomBytes(3).toString('hex')}`,
        label,
        seconds,
        startedAt: now,
        endsAt: now + seconds * 1000,
        completed: false,
      };
      activeTimers.set(timerObj.id, timerObj);
      return {
        ok: true,
        data: { ...timerObj, remainingMs: seconds * 1000 },
      };
    },
  },
];
