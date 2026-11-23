/**
 * Timezone-Aware Natural Date/Time Parser & Spoken Formatter
 * Parses expressions like:
 *   - "in 10 minutes", "in 2 hours", "in 45 seconds", "in 3 days"
 *   - "at 6", "at 6:30 pm", "at 14:00", "tonight at 8"
 *   - "tomorrow morning", "tomorrow afternoon", "tomorrow evening", "tomorrow at 9am"
 *   - "next monday at 10", "friday at 3pm"
 *   - ISO 8601 strings ("2026-11-23T18:00:00+08:00")
 * Pure zero-dependency implementation using Intl.DateTimeFormat.
 */

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
];

export function isValidTimezone(tz) {
  if (!tz || typeof tz !== 'string') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function resolveTimezone(tz) {
  if (isValidTimezone(tz)) return tz;
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

/**
 * Returns local calendar parts { year, month, day, hour, minute, second, weekday } in `timeZone`.
 */
export function getZonedParts(date, timeZone) {
  const tz = resolveTimezone(timeZone);
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'long',
    hourCycle: 'h23',
  });
  const parts = {};
  for (const p of fmt.formatToParts(date)) {
    parts[p.type] = p.value;
  }
  const hour = Number(parts.hour) === 24 ? 0 : Number(parts.hour);
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour,
    minute: Number(parts.minute),
    second: Number(parts.second),
    weekday: WEEKDAYS.indexOf(String(parts.weekday || '').toLowerCase()),
  };
}

/**
 * Converts wall-clock time (year, month 1-12, day, hour 0-23, minute) in `timeZone` to a UTC Date.
 */
export function zonedWallClockToDate({ year, month, day, hour, minute, second = 0 }, timeZone) {
  const tz = resolveTimezone(timeZone);
  const targetUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);
  let guess = new Date(targetUtcMs);

  // Two-pass fixed-point adjustment handles DST boundaries accurately without libraries.
  for (let i = 0; i < 2; i += 1) {
    const p = getZonedParts(guess, tz);
    const shownUtcMs = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const diff = targetUtcMs - shownUtcMs;
    if (diff === 0) break;
    guess = new Date(guess.getTime() + diff);
  }
  return guess;
}

function extractTimeOfDay(text) {
  const lower = text.toLowerCase();

  // Explicit 12h or 24h time: "at 6", "6:30 pm", "14:15", "9am"
  const timeRe = /(?:at\s+)?\b(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?\b/gi;
  let match;
  while ((match = timeRe.exec(lower)) !== null) {
    const rawHour = Number(match[1]);
    const rawMin = match[2] !== undefined ? Number(match[2]) : 0;
    const meridiem = match[3] ? match[3].replace(/\./g, '') : '';
    const hasAt = match[0].trim().startsWith('at ');
    const hasColon = match[2] !== undefined;

    // Avoid mistaking bare numbers like "in 10 minutes" or dates like "Nov 23" for clock times
    if (!hasAt && !hasColon && !meridiem) continue;
    if (rawMin > 59 || rawHour > 23) continue;
    if (meridiem && (rawHour < 1 || rawHour > 12)) continue;

    let hour = rawHour;
    if (meridiem === 'pm' && hour < 12) hour += 12;
    else if (meridiem === 'am' && hour === 12) hour = 0;

    return { hour, minute: rawMin, explicitMeridiem: Boolean(meridiem) || rawHour >= 13 || rawHour === 0 };
  }

  if (/\bnoon\b|\bmidday\b/.test(lower)) return { hour: 12, minute: 0, explicitMeridiem: true };
  if (/\bmidnight\b/.test(lower)) return { hour: 0, minute: 0, explicitMeridiem: true };
  if (/\bmorning\b/.test(lower)) return { hour: 9, minute: 0, explicitMeridiem: true };
  if (/\bafternoon\b/.test(lower)) return { hour: 14, minute: 0, explicitMeridiem: true };
  if (/\bevening\b/.test(lower)) return { hour: 18, minute: 0, explicitMeridiem: true };
  if (/\btonight\b|\bnight\b/.test(lower)) return { hour: 20, minute: 0, explicitMeridiem: true };

  return null;
}

/**
 * Formats a Date into natural spoken English in the user's timezone.
 */
export function formatSpokenDateTime(date, timeZone, now = new Date()) {
  const tz = resolveTimezone(timeZone);
  const target = getZonedParts(date, tz);
  const current = getZonedParts(now, tz);

  const dayDiff = Math.round(
    (Date.UTC(target.year, target.month - 1, target.day) -
      Date.UTC(current.year, current.month - 1, current.day)) /
      86_400_000
  );

  const timeStr = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(date);

  if (dayDiff === 0) return `today at ${timeStr}`;
  if (dayDiff === 1) return `tomorrow at ${timeStr}`;

  const dateStr = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  }).format(date);

  return `${dateStr} at ${timeStr}`;
}

/**
 * Parses natural-language datetime expressions using the user's saved timezone.
 * Returns { ok, date, iso, spoken, timezone } or { ok: false, error }.
 */
export function parseNaturalDateTime(input, timeZone, now = new Date()) {
  const tz = resolveTimezone(timeZone);
  const raw = String(input || '').trim();
  if (!raw) return { ok: false, error: 'Date or time expression is required.' };
  const lower = raw.toLowerCase();

  // 1. Direct ISO 8601 date/time string
  if (/^\d{4}-\d{2}-\d{2}(?:[T\s]\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?)?$/.test(raw)) {
    const hasOffset = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw);
    let dt;
    if (hasOffset) {
      dt = new Date(raw);
    } else {
      const [datePart, timePart = '09:00:00'] = raw.split(/[T\s]/);
      const [y, mo, d] = datePart.split('-').map(Number);
      const [h = 9, mi = 0, s = 0] = timePart.split(':').map(Number);
      dt = zonedWallClockToDate({ year: y, month: mo, day: d, hour: h, minute: mi, second: s }, tz);
    }
    if (!Number.isNaN(dt.getTime())) {
      return { ok: true, date: dt, iso: dt.toISOString(), spoken: formatSpokenDateTime(dt, tz, now), timezone: tz };
    }
  }

  // 2. Relative duration: "in 15 minutes", "in 2 hours", "in 30 seconds", "in 1 day"
  const relMatch = lower.match(
    /\bin\s+(?:a|an|one|(\d+(?:\.\d+)?))\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?)\b/
  );
  if (relMatch) {
    const qty = relMatch[1] ? Number(relMatch[1]) : 1;
    const unit = relMatch[2];
    let multMs = 60_000;
    if (unit.startsWith('sec')) multMs = 1_000;
    else if (unit.startsWith('min')) multMs = 60_000;
    else if (unit.startsWith('h')) multMs = 3_600_000;
    else if (unit.startsWith('d')) multMs = 86_400_000;
    else if (unit.startsWith('w')) multMs = 7 * 86_400_000;

    const dt = new Date(now.getTime() + Math.round(qty * multMs));
    return { ok: true, date: dt, iso: dt.toISOString(), spoken: formatSpokenDateTime(dt, tz, now), timezone: tz };
  }

  // 3. Calendar day + optional time of day
  const nowParts = getZonedParts(now, tz);
  let targetYear = nowParts.year;
  let targetMonth = nowParts.month;
  let targetDay = nowParts.day;
  let dayExplicit = false;

  if (/\bday after tomorrow\b/.test(lower)) {
    const shifted = new Date(Date.UTC(targetYear, targetMonth - 1, targetDay + 2));
    targetYear = shifted.getUTCFullYear();
    targetMonth = shifted.getUTCMonth() + 1;
    targetDay = shifted.getUTCDate();
    dayExplicit = true;
  } else if (/\btomorrow\b/.test(lower)) {
    const shifted = new Date(Date.UTC(targetYear, targetMonth - 1, targetDay + 1));
    targetYear = shifted.getUTCFullYear();
    targetMonth = shifted.getUTCMonth() + 1;
    targetDay = shifted.getUTCDate();
    dayExplicit = true;
  } else if (/\btoday\b|\btonight\b|\bthis\s+(?:morning|afternoon|evening)\b/.test(lower)) {
    dayExplicit = true;
  } else {
    // Weekday match: "next monday", "friday"
    for (let w = 0; w < WEEKDAYS.length; w += 1) {
      const re = new RegExp(`\\b(?:(next)\\s+)?${WEEKDAYS[w]}\\b`);
      const wm = lower.match(re);
      if (wm) {
        let delta = (w - nowParts.weekday + 7) % 7;
        if (delta === 0 || wm[1]) delta = delta === 0 ? 7 : delta;
        const shifted = new Date(Date.UTC(targetYear, targetMonth - 1, targetDay + delta));
        targetYear = shifted.getUTCFullYear();
        targetMonth = shifted.getUTCMonth() + 1;
        targetDay = shifted.getUTCDate();
        dayExplicit = true;
        break;
      }
    }

    // Explicit Month + Day: "December 5", "Nov 25"
    if (!dayExplicit) {
      for (let m = 0; m < MONTHS.length; m += 1) {
        const shortM = MONTHS[m].slice(0, 3);
        const re = new RegExp(`\\b(?:${MONTHS[m]}|${shortM})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s*(\\d{4}))?\\b`);
        const mm = lower.match(re);
        if (mm) {
          targetMonth = m + 1;
          targetDay = Number(mm[1]);
          if (mm[2]) targetYear = Number(mm[2]);
          else if (
            targetMonth < nowParts.month ||
            (targetMonth === nowParts.month && targetDay < nowParts.day)
          ) {
            targetYear += 1;
          }
          dayExplicit = true;
          break;
        }
      }
    }
  }

  const tod = extractTimeOfDay(lower);
  if (!dayExplicit && !tod) {
    return {
      ok: false,
      error: `I couldn't understand the date or time "${raw}". Try something like "at 6 pm", "in 20 minutes", or "tomorrow morning".`,
    };
  }

  let hour = tod ? tod.hour : 9;
  const minute = tod ? tod.minute : 0;

  // Smart AM/PM inference when user says bare "at 6" without am/pm
  if (tod && !tod.explicitMeridiem && hour >= 1 && hour <= 11) {
    if (/\b(evening|tonight|night)\b/.test(lower)) {
      hour += 12;
    } else if (/\bmorning\b/.test(lower)) {
      // keep AM
    } else if (!dayExplicit) {
      // Pick the next upcoming occurrence of that hour (AM or PM)
      const amCandidate = zonedWallClockToDate(
        { year: targetYear, month: targetMonth, day: targetDay, hour, minute },
        tz
      );
      const pmCandidate = zonedWallClockToDate(
        { year: targetYear, month: targetMonth, day: targetDay, hour: hour + 12, minute },
        tz
      );
      if (amCandidate.getTime() <= now.getTime() && pmCandidate.getTime() > now.getTime()) {
        hour += 12;
      }
    }
  }

  let dt = zonedWallClockToDate({ year: targetYear, month: targetMonth, day: targetDay, hour, minute }, tz);

  // If no explicit date was given and the time already passed today, move to tomorrow
  if (!dayExplicit && dt.getTime() <= now.getTime()) {
    const shifted = new Date(Date.UTC(targetYear, targetMonth - 1, targetDay + 1));
    dt = zonedWallClockToDate(
      {
        year: shifted.getUTCFullYear(),
        month: shifted.getUTCMonth() + 1,
        day: shifted.getUTCDate(),
        hour,
        minute,
      },
      tz
    );
  }

  return {
    ok: true,
    date: dt,
    iso: dt.toISOString(),
    spoken: formatSpokenDateTime(dt, tz, now),
    timezone: tz,
  };
}

/**
 * Resolves a calendar range string ("today", "tomorrow", "this week", "upcoming", "all")
 * into { startMs, endMs, label }.
 */
export function resolveDateRange(rangeInput, timeZone, now = new Date()) {
  const tz = resolveTimezone(timeZone);
  const p = getZonedParts(now, tz);
  const startOfToday = zonedWallClockToDate(
    { year: p.year, month: p.month, day: p.day, hour: 0, minute: 0, second: 0 },
    tz
  ).getTime();
  const dayMs = 86_400_000;
  const r = String(rangeInput || 'upcoming').toLowerCase().trim();

  if (r === 'today') {
    return { startMs: startOfToday, endMs: startOfToday + dayMs, label: 'today' };
  }
  if (r === 'tomorrow') {
    return { startMs: startOfToday + dayMs, endMs: startOfToday + 2 * dayMs, label: 'tomorrow' };
  }
  if (r === 'week' || r === 'this week' || r === 'next 7 days') {
    return { startMs: startOfToday, endMs: startOfToday + 7 * dayMs, label: 'this week' };
  }
  if (r === 'all') {
    return { startMs: 0, endMs: Number.MAX_SAFE_INTEGER, label: 'all saved events' };
  }
  return { startMs: now.getTime() - 3_600_000, endMs: startOfToday + 30 * dayMs, label: 'upcoming' };
}
