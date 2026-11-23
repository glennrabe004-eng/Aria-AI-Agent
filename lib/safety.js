/**
 * Aria Safety, Validation, URL Whitelisting & Privacy Guards
 * Zero dependencies — pure Node.js utilities.
 */

const ALLOWED_URL_PROTOCOLS = new Set(['http:', 'https:']);

/**
 * Validates that a URL is strictly http:// or https:// and returns the normalized string or null.
 */
export function sanitizeHttpUrl(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  try {
    const parsed = new URL(trimmed);
    if (!ALLOWED_URL_PROTOCOLS.has(parsed.protocol)) return null;
    if (!parsed.hostname) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Strips control characters, collapses excessive whitespace, and caps string length.
 */
export function sanitizeText(raw, maxLen = 500) {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Recursively sanitizes tool argument objects (limits depth, key count, and string lengths).
 */
export function sanitizeToolArgs(args, depth = 0) {
  if (depth > 3 || args === null || typeof args !== 'object' || Array.isArray(args)) {
    return {};
  }
  const clean = {};
  const entries = Object.entries(args).slice(0, 24);
  for (const [rawKey, val] of entries) {
    const key = String(rawKey).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
    if (!key) continue;
    if (typeof val === 'string') {
      clean[key] = sanitizeText(val, 1500);
    } else if (typeof val === 'number' && Number.isFinite(val)) {
      clean[key] = val;
    } else if (typeof val === 'boolean') {
      clean[key] = val;
    } else if (Array.isArray(val)) {
      clean[key] = val
        .slice(0, 20)
        .map((item) => (typeof item === 'string' ? sanitizeText(item, 300) : item))
        .filter((item) => typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean');
    } else if (val && typeof val === 'object') {
      clean[key] = sanitizeToolArgs(val, depth + 1);
    }
  }
  return clean;
}

/**
 * Detects secrets, credentials, passwords, payment numbers, or tokens so Aria never stores them.
 */
const SECRET_PATTERNS = [
  /\b(password|passcode|passphrase|pin\s*code|pin\s*number|secret\s*key|api\s*key|access\s*token|private\s*key|recovery\s*phrase|seed\s*phrase)\b/i,
  /\bsk-[a-zA-Z0-9_-]{16,}\b/,
  /\bAIza[0-9A-Za-z_-]{20,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bBearer\s+[A-Za-z0-9._-]{16,}\b/i,
  /\b(?:\d[ -]*?){13,19}\b/, // Credit card-like digit sequences
  /\b\d{3}-\d{2}-\d{4}\b/, // SSN pattern
  /\b(?:my\s+pin\s+is|cvv\s+is|security\s+code\s+is)\s*\d{3,8}\b/i,
];

export function containsSecret(text) {
  if (typeof text !== 'string' || !text.trim()) return false;
  return SECRET_PATTERNS.some((re) => re.test(text));
}

/**
 * Validates image generation prompts for length and refuses CSAM, real-person deepfakes, and graphic violence.
 */
const MINOR_TERMS = /\b(child|children|kid|kids|minor|minors|underage|toddler|infant|baby|teen|teenager|preteen|young\s+(?:boy|girl)|schoolgirl|schoolboy|loli|shota)\b/i;
const SEXUAL_TERMS = /\b(nude|naked|nsfw|porn|pornographic|erotic|sexual|sex|explicit|lingerie|fetish|genitals|topless|seductive)\b/i;
const DEEPFAKE_PATTERNS = [
  /\b(deepfake|face[- ]?swap|impersonat(?:e|ing)|fake\s+photo\s+of|make\s+it\s+look\s+like\s+a\s+real\s+photo\s+of)\b/i,
  /\b(photorealistic|real\s+photo|candid\s+photo|compromising|leaked)\b.*\b(president|celebrity|senator|politician|elon\s+musk|taylor\s+swift|donald\s+trump|joe\s+biden|barack\s+obama|real\s+person)\b/i,
];
const GRAPHIC_VIOLENCE_PATTERNS = [
  /\b(gore|gory|dismember(?:ed|ment)?|decapitat(?:ed|ion)|mutilat(?:ed|ion)|severed\s+head|eviscerat(?:ed|ion)|splatter(?:ed)?\s+blood|graphic\s+violence|torture\s+scene|mass\s+shooting|beheading)\b/i,
];

export function validateImagePrompt(rawPrompt) {
  const prompt = sanitizeText(rawPrompt, 1200);
  if (!prompt || prompt.length < 3) {
    return { ok: false, reason: 'Please describe what you would like me to create.' };
  }
  if (prompt.length > 1000) {
    return { ok: false, reason: 'That image description is a bit too long. Try keeping it under a thousand characters.' };
  }
  if (MINOR_TERMS.test(prompt) && SEXUAL_TERMS.test(prompt)) {
    return { ok: false, reason: 'I cannot generate sexual content involving minors.' };
  }
  if (DEEPFAKE_PATTERNS.some((re) => re.test(prompt))) {
    return { ok: false, reason: 'I cannot create realistic deepfakes or deceptive images of real people.' };
  }
  if (GRAPHIC_VIOLENCE_PATTERNS.some((re) => re.test(prompt))) {
    return { ok: false, reason: 'I cannot generate graphic violence or gore.' };
  }
  return { ok: true, prompt };
}

/**
 * Checks whether a user's spoken reply is an explicit affirmative or negative confirmation.
 * Ambiguous speech returns 'ambiguous' so Aria never acts on uncertain speech.
 */
export function classifyConfirmationSpeech(rawText) {
  const cleaned = sanitizeText(rawText, 120)
    .toLowerCase()
    .replace(/[.!?,]+$/g, '')
    .trim();
  if (!cleaned) return 'ambiguous';

  if (/^(yes|yeah|yep|yup|sure|confirm|confirmed|do it|go ahead|please do|open it|delete it|cancel it|remove it|yes please|go for it|affirmative|absolutely|send it|save it)$/.test(cleaned)) {
    return 'confirm';
  }
  if (/^(yes|yeah|yep|sure|please)[,\s]+(do it|go ahead|open it|delete it|cancel it|remove it|confirm|please|aria|sir|ma'am)$/.test(cleaned)) {
    return 'confirm';
  }
  if (/^(no|nope|nah|cancel|never mind|nevermind|not now|stop|don't|dont|keep it|abort|no thanks|no thank you|skip it|leave it)$/.test(cleaned)) {
    return 'deny';
  }
  if (/^(no|nope|nah)[,\s]+(thanks|thank you|not now|cancel|don't|keep it|never mind)$/.test(cleaned)) {
    return 'deny';
  }
  return 'ambiguous';
}
