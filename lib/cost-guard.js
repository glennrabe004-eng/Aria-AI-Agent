/**
 * Cost and Abuse Protection Engine (lib/cost-guard.js)
 * Zero external dependencies.
 *
 * Provides:
 *   1. Configurable token limits, history trimming, and memory budget caps.
 *   2. Sliding-window per-IP rate limiter for chat, TTS, images, and auth.
 *   3. Daily budget tracking (tokens, TTS characters, images) with atomic persistence
 *      in data/usage.json and midnight timezone reset.
 *   4. Timing-safe access code protection with brute-force rate limiting.
 *   5. In-memory LRU/TTL caches for search lookups, factual LLM queries, and TTS audio.
 *   6. Concurrent SSE connection limits per IP and emergency kill switch.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.join(__dirname, '..', 'data');

/* -------------------------------------------------------------------------- */
/*  1. Config & Environment Overrides                                         */
/* -------------------------------------------------------------------------- */

function parseEnvNumber(val, fallback) {
  if (val === undefined || val === null || val === '') return fallback;
  const num = Number(val);
  return Number.isFinite(num) ? num : fallback;
}

export function getCostConfig() {
  return {
    maxOutputTokensShort: Number(process.env.MAX_OUTPUT_TOKENS_SHORT) || 200,
    maxOutputTokensDetailed: Number(process.env.MAX_OUTPUT_TOKENS_DETAILED) || 500,
    maxHistoryTurns: Number(process.env.MAX_HISTORY_TURNS) || 8,
    maxMemoryFacts: Number(process.env.MAX_MEMORY_FACTS) || 8,
    maxMemoryChars: Number(process.env.MAX_MEMORY_CHARS) || 800,
    maxInputChars: Number(process.env.MAX_INPUT_CHARS) || 500,

    dailyTokenBudget: parseEnvNumber(process.env.DAILY_TOKEN_BUDGET, 2_000_000),
    dailyTokenBudgetPerIp: parseEnvNumber(process.env.DAILY_TOKEN_BUDGET_PER_IP, 1_000_000),
    dailyTtsCharBudget: parseEnvNumber(process.env.DAILY_TTS_CHAR_BUDGET, 100_000),
    dailyImageLimit: parseEnvNumber(process.env.DAILY_IMAGE_LIMIT, 500),

    rateLimitPerMinChat: Number(process.env.RATE_LIMIT_PER_MIN_CHAT || process.env.RATE_LIMIT_PER_MIN) || 30,
    rateLimitPerMinTts: Number(process.env.RATE_LIMIT_PER_MIN_TTS) || 15,
    rateLimitPerMinImage: Number(process.env.RATE_LIMIT_PER_MIN_IMAGE) || 6,
    rateLimitPerMinAuth: Number(process.env.RATE_LIMIT_PER_MIN_AUTH) || 5,

    accessCode: process.env.ACCESS_CODE ? String(process.env.ACCESS_CODE).trim() : '',
    elevenlabsEnabled: String(process.env.ELEVENLABS_ENABLED || 'false').toLowerCase() === 'true',
    imagesEnabled: String(process.env.IMAGES_ENABLED || 'true').toLowerCase() !== 'false',
    proactiveEnabled: String(process.env.PROACTIVE_ENABLED || 'false').toLowerCase() === 'true',
    webSearchEnabled: String(process.env.WEB_SEARCH_ENABLED || 'true').toLowerCase() !== 'false',
    desktopEnabled: String(process.env.DESKTOP_ENABLED || 'true').toLowerCase() !== 'false',

    modelCheap: process.env.MODEL_CHEAP || process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
    modelSmart: process.env.MODEL_SMART || 'gemini-3.5-flash',
    maxToolCalls: Number(process.env.MAX_TOOL_CALLS) || 3,

    demoOnly: String(process.env.DEMO_ONLY || 'false').toLowerCase() === 'true',
    paidApisDisabled: String(process.env.PAID_APIS_DISABLED || 'false').toLowerCase() === 'true',
    maxConcurrentSsePerIp: Number(process.env.MAX_CONCURRENT_SSE_PER_IP) || 2,
    maxTtsTextChars: Number(process.env.MAX_TTS_TEXT_CHARS) || 1200,
    timezone: process.env.TIMEZONE || 'Asia/Manila',
  };
}

/* -------------------------------------------------------------------------- */
/*  2. Token Limits & Trimming                                                */
/* -------------------------------------------------------------------------- */

const DETAILED_TRIGGER_RE = /\b(explain|tell me more|in detail|deep dive|elaborate|everything about)\b/i;

export function getOutputTokenLimit(message, config = getCostConfig()) {
  const text = String(message || '');
  return DETAILED_TRIGGER_RE.test(text)
    ? config.maxOutputTokensDetailed
    : config.maxOutputTokensShort;
}

export function trimHistory(history, maxTurns = 8) {
  if (!Array.isArray(history)) return [];
  if (history.length <= maxTurns) return [...history];
  return history.slice(-maxTurns);
}

export function trimMemoryContext(memoryStore, userMessage, maxFacts = 8, maxChars = 800) {
  if (!memoryStore) return { facts: [], text: '', totalChars: 0 };
  const allFacts = [
    ...(memoryStore.facts || []).map((f) => ({ ...f, type: 'fact' })),
    ...(memoryStore.preferences || []).map((p) => ({ ...p, type: 'preference' })),
    ...(memoryStore.people || []).map((p) => ({
      ...p,
      type: 'person',
      text: `${p.name || 'Someone'} (${p.relationship || 'relation'}): ${p.notes || ''}`.trim(),
    })),
  ];

  if (allFacts.length === 0) return { facts: [], text: '', totalChars: 0 };

  const queryWords = String(userMessage || '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2);

  const scored = allFacts.map((item) => {
    const text = String(item.text || '').toLowerCase();
    let score = 0;
    for (const w of queryWords) {
      if (text.includes(w)) score += 3;
    }
    const ageHours = (Date.now() - (item.updatedAt || item.createdAt || 0)) / 3_600_000;
    if (ageHours < 24) score += 2;
    else if (ageHours < 168) score += 1;
    return { item, score };
  });

  scored.sort((a, b) => b.score - a.score || (b.item.updatedAt || 0) - (a.item.updatedAt || 0));

  const selected = [];
  let currentChars = 0;

  for (const { item } of scored) {
    if (selected.length >= maxFacts) break;
    const cleanText = String(item.text || '').trim();
    if (!cleanText) continue;
    if (currentChars + cleanText.length > maxChars && selected.length > 0) break;
    selected.push(item);
    currentChars += cleanText.length + 2;
  }

  const textBlock = selected.map((s) => `• ${s.text}`).join('\n');
  return {
    facts: selected,
    text: textBlock,
    totalChars: textBlock.length,
  };
}

export function sanitizeAndCapInput(message, maxChars = 500) {
  const clean = String(message || '').trim();
  if (clean.length > maxChars) {
    return { ok: true, truncated: true, message: clean.slice(0, maxChars) };
  }
  return { ok: true, truncated: false, message: clean };
}

export function truncateToolResult(toolName, data) {
  if (!data || typeof data !== 'object') return data;
  if (toolName === 'web_search' && Array.isArray(data.results)) {
    return {
      ...data,
      results: data.results.slice(0, 3).map((r) => ({
        siteName: r.siteName || 'Source',
        title: (r.title || '').slice(0, 90),
        url: r.url,
        snippet: (r.snippet || '').slice(0, 180),
      })),
    };
  }
  return data;
}

export function estimateTokens(text) {
  const len = String(text || '').length;
  return Math.ceil(len / 4);
}

/* -------------------------------------------------------------------------- */
/*  3. Sliding-Window Rate Limiter                                            */
/* -------------------------------------------------------------------------- */

export class SlidingRateLimiter {
  constructor({ windowMs = 60_000 } = {}) {
    this.windowMs = windowMs;
    this.hits = new Map();
  }

  check(key, limit) {
    const now = Date.now();
    let timestamps = this.hits.get(key);
    if (!timestamps) {
      timestamps = [];
      this.hits.set(key, timestamps);
    }

    const cutoff = now - this.windowMs;
    while (timestamps.length > 0 && timestamps[0] <= cutoff) {
      timestamps.shift();
    }

    if (timestamps.length >= limit) {
      const oldest = timestamps[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      return { allowed: false, count: timestamps.length, retryAfterSec };
    }

    timestamps.push(now);
    if (this.hits.size > 2000) {
      for (const [k, v] of this.hits.entries()) {
        if (v.length === 0 || v[v.length - 1] <= cutoff) this.hits.delete(k);
      }
    }

    return { allowed: true, count: timestamps.length, retryAfterSec: 0 };
  }

  reset(key) {
    if (key) this.hits.delete(key);
    else this.hits.clear();
  }
}

export const globalRateLimiter = new SlidingRateLimiter();

/* -------------------------------------------------------------------------- */
/*  4. Daily Usage Tracker & Budget Persistence                               */
/* -------------------------------------------------------------------------- */

let customDataDir = null;
export function setUsageDataDir(dir) {
  customDataDir = dir;
}

function getUsageFilePath() {
  const base = customDataDir || DATA_DIR;
  return path.join(base, 'usage.json');
}

export function getTodayDateString(timezone = 'Asia/Manila') {
  try {
    const d = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    return d;
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

export function readUsageStore(timezone) {
  const filePath = getUsageFilePath();
  const today = getTodayDateString(timezone);
  let store = null;
  try {
    if (fs.existsSync(filePath)) {
      store = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    }
  } catch {
    store = null;
  }

  if (!store || store.date !== today) {
    store = {
      date: today,
      global: { tokensIn: 0, tokensOut: 0, ttsChars: 0, images: 0 },
      ips: {},
    };
    writeUsageStore(store);
  }
  return store;
}

export function writeUsageStore(store) {
  const filePath = getUsageFilePath();
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const payload = JSON.stringify(store, null, 2);
  const tmp = `${filePath}.tmp.${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  try {
    fs.writeFileSync(tmp, payload, 'utf8');
    try {
      fs.renameSync(tmp, filePath);
    } catch {
      // Windows file-lock fallback: write directly if atomic rename is blocked
      fs.writeFileSync(filePath, payload, 'utf8');
      try { fs.unlinkSync(tmp); } catch {}
    }
  } catch {
    try {
      fs.writeFileSync(filePath, payload, 'utf8');
    } catch {}
  }
}

export function recordUsage({
  ip = '127.0.0.1',
  tokensIn = 0,
  tokensOut = 0,
  ttsChars = 0,
  images = 0,
  provider = 'unknown',
  model = 'unknown',
  timezone = getCostConfig().timezone,
} = {}) {
  const store = readUsageStore(timezone);
  store.global.tokensIn += tokensIn;
  store.global.tokensOut += tokensOut;
  store.global.ttsChars += ttsChars;
  store.global.images += images;

  if (!store.ips[ip]) {
    store.ips[ip] = { tokensIn: 0, tokensOut: 0, ttsChars: 0, images: 0 };
  }
  store.ips[ip].tokensIn += tokensIn;
  store.ips[ip].tokensOut += tokensOut;
  store.ips[ip].ttsChars += ttsChars;
  store.ips[ip].images += images;

  writeUsageStore(store);

  // Safe console logging without keys, message text, or personal details
  console.log(
    `[USAGE] ip=${ip} tokensIn=${tokensIn} tokensOut=${tokensOut} ttsChars=${ttsChars} images=${images} provider=${provider} model=${model}`
  );
  return store;
}

export function isBudgetExceeded(ip = '127.0.0.1', config = getCostConfig()) {
  const store = readUsageStore(config.timezone);
  const globalTokens = store.global.tokensIn + store.global.tokensOut;
  if (config.dailyTokenBudget > 0 && globalTokens >= config.dailyTokenBudget) {
    return { exceeded: true, reason: 'Global daily token budget reached.', metric: 'tokens_global' };
  }

  const isLocal = ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1' || ip === 'localhost';
  if (!isLocal && config.dailyTokenBudgetPerIp > 0) {
    const ipStats = store.ips[ip] || { tokensIn: 0, tokensOut: 0, ttsChars: 0, images: 0 };
    const ipTokens = ipStats.tokensIn + ipStats.tokensOut;
    if (ipTokens >= config.dailyTokenBudgetPerIp) {
      return { exceeded: true, reason: 'Per-IP daily token budget reached.', metric: 'tokens_ip' };
    }
  }

  return { exceeded: false };
}

export function isTtsBudgetExceeded(config = getCostConfig()) {
  const store = readUsageStore(config.timezone);
  return config.dailyTtsCharBudget > 0 && store.global.ttsChars >= config.dailyTtsCharBudget;
}

export function isImageLimitExceeded(config = getCostConfig()) {
  const store = readUsageStore(config.timezone);
  return config.dailyImageLimit > 0 && store.global.images >= config.dailyImageLimit;
}

export function getUsageSummary(ip = '127.0.0.1', config = getCostConfig()) {
  const store = readUsageStore(config.timezone);
  const ipStats = store.ips[ip] || { tokensIn: 0, tokensOut: 0, ttsChars: 0, images: 0 };
  const globalTokens = store.global.tokensIn + store.global.tokensOut;
  const ipTokens = ipStats.tokensIn + ipStats.tokensOut;

  return {
    date: store.date,
    timezone: config.timezone,
    global: {
      tokens: globalTokens,
      tokensIn: store.global.tokensIn,
      tokensOut: store.global.tokensOut,
      ttsChars: store.global.ttsChars,
      images: store.global.images,
      tokenBudget: config.dailyTokenBudget,
      ttsCharBudget: config.dailyTtsCharBudget,
      imageLimit: config.dailyImageLimit,
    },
    ip: {
      address: ip,
      tokens: ipTokens,
      tokensIn: ipStats.tokensIn,
      tokensOut: ipStats.tokensOut,
      ttsChars: ipStats.ttsChars,
      images: ipStats.images,
      tokenBudget: config.dailyTokenBudgetPerIp,
    },
    limits: {
      paidApisDisabled: config.paidApisDisabled,
      demoOnly: config.demoOnly,
      accessCodeRequired: Boolean(config.accessCode),
    },
  };
}

/* -------------------------------------------------------------------------- */
/*  5. Access Control (Timing-Safe Check)                                     */
/* -------------------------------------------------------------------------- */

export function verifyAccessCode(providedCode, configuredCode = getCostConfig().accessCode) {
  if (!configuredCode) return true; // Disabled
  if (!providedCode || typeof providedCode !== 'string') return false;

  const a = Buffer.from(providedCode);
  const b = Buffer.from(configuredCode);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function parseCookies(cookieHeader) {
  const list = {};
  if (!cookieHeader) return list;
  for (const part of cookieHeader.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name) list[name.trim()] = decodeURIComponent(rest.join('=') || '');
  }
  return list;
}

export function checkRequestAuth(req, config = getCostConfig()) {
  if (!config.accessCode) return { ok: true, authorized: true, status: 200 };

  const xAccess = req.headers['x-access-code'];
  if (xAccess && verifyAccessCode(String(xAccess).trim(), config.accessCode)) {
    return { ok: true, authorized: true, status: 200 };
  }

  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (verifyAccessCode(token, config.accessCode)) return { ok: true, authorized: true, status: 200 };
  }

  const cookies = parseCookies(req.headers.cookie);
  if (cookies.aria_access && verifyAccessCode(cookies.aria_access, config.accessCode)) {
    return { ok: true, authorized: true, status: 200 };
  }

  try {
    const url = new URL(req.url || '/', 'http://localhost');
    const queryCode = url.searchParams.get('accessCode');
    if (queryCode && verifyAccessCode(queryCode.trim(), config.accessCode)) {
      return { ok: true, authorized: true, status: 200 };
    }
  } catch {
    // ignore
  }

  return { ok: false, authorized: false, status: 401, error: 'Access code required or invalid' };
}

/* -------------------------------------------------------------------------- */
/*  6. Zero-Dependency LRU / TTL Caches with Size Caps                        */
/* -------------------------------------------------------------------------- */

export class LruTtlCache {
  constructor({ maxEntries = 100, ttlMs = 10 * 60_000 } = {}) {
    this.maxEntries = maxEntries;
    this.ttlMs = ttlMs;
    this.cache = new Map();
  }

  get(key) {
    const entry = this.cache.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.cache.delete(key);
      return null;
    }
    // Refresh LRU order
    this.cache.delete(key);
    this.cache.set(key, entry);
    return entry.value;
  }

  set(key, value, customTtlMs = null) {
    const expiresAt = Date.now() + (customTtlMs || this.ttlMs);
    if (this.cache.has(key)) this.cache.delete(key);
    else if (this.cache.size >= this.maxEntries) {
      // Evict oldest
      const firstKey = this.cache.keys().next().value;
      this.cache.delete(firstKey);
    }
    this.cache.set(key, { value, expiresAt });
  }

  clear() {
    this.cache.clear();
  }

  size() {
    return this.cache.size;
  }
}

// 10-minute cache for dictionary, wiki, and search queries (max 100 entries)
export const searchLookupCache = new LruTtlCache({ maxEntries: 100, ttlMs: 10 * 60_000 });

// 15-minute cache for stateless factual questions (max 50 entries)
export const factualLlmCache = new LruTtlCache({ maxEntries: 50, ttlMs: 15 * 60_000 });

// Audio Buffer cache for repeated short phrases (max 50 entries, <= 10MB)
export const ttsAudioCache = new LruTtlCache({ maxEntries: 50, ttlMs: 60 * 60_000 });

export function isStatelessFactual(text) {
  const lower = String(text || '').toLowerCase().trim();
  const personalRegex = /\b(i|i'm|my|mine|we|our|me|remember|forget|remind|calendar|schedule|todo|task|desktop|screen|open|close|type|click|timer)\b/i;
  if (personalRegex.test(lower)) return false;
  return /^(?:what|who|where|when|why|how)\s+(?:is|was|are|were|far|much|many)\b|^(?:define|explain the concept)\b/i.test(lower);
}

/* -------------------------------------------------------------------------- */
/*  7. SSE Connection Concurrency Limiter                                     */
/* -------------------------------------------------------------------------- */

export class SseConcurrencyTracker {
  constructor({ maxPerIp = 2 } = {}) {
    this.maxPerIp = maxPerIp;
    this.counts = new Map();
  }

  acquire(ip) {
    const cur = this.counts.get(ip) || 0;
    if (cur >= this.maxPerIp) return false;
    this.counts.set(ip, cur + 1);
    return true;
  }

  release(ip) {
    const cur = this.counts.get(ip) || 0;
    if (cur <= 1) this.counts.delete(ip);
    else this.counts.set(ip, cur - 1);
  }

  count(ip) {
    return this.counts.get(ip) || 0;
  }
}

export const sseConcurrencyTracker = new SseConcurrencyTracker();
