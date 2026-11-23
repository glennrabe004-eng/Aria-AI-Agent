/**
 * Proactive Reminder & Calendar Event Scheduler
 * Checks data/reminders.json and data/events.json every 30 seconds and pushes
 * due items over connected /api/events SSE streams.
 */

import { readReminders, writeReminders, readEvents, writeEvents, readSettings, readMemoryStore } from './store.js';
import { formatSpokenDateTime } from './time-parser.js';

export class ProactiveScheduler {
  constructor({ intervalMs = 30_000 } = {}) {
    this.intervalMs = intervalMs;
    this.clients = new Set();
    this.timer = null;
    this.heartbeatTimer = null;
  }

  addClient(res) {
    this.clients.add(res);
    res.on('close', () => {
      this.clients.delete(res);
    });
  }

  broadcast(eventName, payload) {
    const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of this.clients) {
      if (!res.writableEnded) {
        try {
          res.write(frame);
        } catch {
          this.clients.delete(res);
        }
      } else {
        this.clients.delete(res);
      }
    }
  }

  /**
   * Evaluates due reminders and upcoming events (within 1 minute of start) once.
   * Returns list of newly triggered notifications (useful for unit testing).
   */
  tick(now = new Date()) {
    const nowMs = now.getTime();
    const settings = readSettings();
    const memory = readMemoryStore();
    const tz = memory.profile.timezone;
    const triggered = [];

    // 1. Due reminders
    const reminders = readReminders();
    let remindersChanged = false;
    for (const rem of reminders) {
      if (rem.status !== 'pending') continue;
      const dueMs = new Date(rem.datetime).getTime();
      if (Number.isFinite(dueMs) && dueMs <= nowMs) {
        rem.status = 'triggered';
        rem.triggeredAt = now.toISOString();
        remindersChanged = true;

        const notification = {
          kind: 'reminder_due',
          id: rem.id,
          text: rem.text,
          datetime: rem.datetime,
          spoken: `Quick reminder: ${rem.text}.`,
          proactiveAllowed: settings.proactiveSpeech && !settings.doNotDisturb,
        };
        triggered.push(notification);
        this.broadcast('reminder_due', notification);
      }
    }
    if (remindersChanged) {
      writeReminders(reminders);
    }

    // 2. Starting calendar events (fires when within 60 seconds of start time)
    const events = readEvents();
    let eventsChanged = false;
    for (const ev of events) {
      if (ev.notified) continue;
      const startMs = new Date(ev.datetime).getTime();
      if (Number.isFinite(startMs) && startMs <= nowMs + 60_000 && startMs >= nowMs - 300_000) {
        ev.notified = true;
        ev.notifiedAt = now.toISOString();
        eventsChanged = true;

        const whenSpoken = formatSpokenDateTime(new Date(startMs), tz, now);
        const notification = {
          kind: 'event_due',
          id: ev.id,
          title: ev.title,
          datetime: ev.datetime,
          spoken: `Heads up, you have ${ev.title} scheduled for ${whenSpoken}.`,
          proactiveAllowed: settings.proactiveSpeech && !settings.doNotDisturb,
        };
        triggered.push(notification);
        this.broadcast('event_due', notification);
      }
    }
    if (eventsChanged) {
      writeEvents(events);
    }

    return triggered;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      try {
        this.tick();
      } catch {
        // Keep scheduler resilient
      }
    }, this.intervalMs);
    this.timer.unref?.();

    this.heartbeatTimer = setInterval(() => {
      this.broadcast('ping', { ts: Date.now() });
    }, 25_000);
    this.heartbeatTimer.unref?.();
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const res of this.clients) {
      try {
        if (!res.writableEnded) res.end();
      } catch {
        // ignore
      }
    }
    this.clients.clear();
  }
}
