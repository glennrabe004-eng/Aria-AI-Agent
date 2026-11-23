/**
 * Aria Local JSON Data Store (/data/*.json)
 * Handles atomic reads/writes, schema normalization, legacy memory migration,
 * and full privacy controls (view, selective delete, forget everything).
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_DATA_DIR = path.join(__dirname, '..', 'data');

let activeDataDir = DEFAULT_DATA_DIR;

export function setDataDir(dirPath) {
  activeDataDir = dirPath || DEFAULT_DATA_DIR;
}

export function getDataDir() {
  return activeDataDir;
}

function filePath(name) {
  return path.join(activeDataDir, name);
}

function ensureDir() {
  fs.mkdirSync(activeDataDir, { recursive: true });
}

function readJsonSafe(name, fallback) {
  try {
    const p = filePath(name);
    if (!fs.existsSync(p)) return structuredClone(fallback);
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
    return parsed;
  } catch {
    return structuredClone(fallback);
  }
}

function writeJsonAtomic(name, data) {
  ensureDir();
  const p = filePath(name);
  const tmp = `${p}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, p);
}

export function createDefaultMemory() {
  return {
    profile: {
      name: '',
      title: 'sir',
      city: '',
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    },
    facts: [],
    preferences: [],
    people: [],
  };
}

export function createDefaultSettings() {
  return {
    features: {
      memory: true,
      reminders: true,
      web_search: true,
      image_generation: true,
      utilities: true,
      screen_vision: true,
      desktop_control: true,
    },
    proactiveSpeech: true,
    doNotDisturb: false,
  };
}

/**
 * Normalizes memory.json, seamlessly migrating legacy array-format memory files
 * into { profile: { name, title, city, timezone }, facts: [], preferences: [], people: [] }.
 */
export function readMemoryStore() {
  const def = createDefaultMemory();
  const raw = readJsonSafe('memory.json', def);

  if (Array.isArray(raw)) {
    const migrated = createDefaultMemory();
    for (const item of raw) {
      if (!item || typeof item.fact !== 'string') continue;
      const factText = item.fact.trim();
      if (!factText) continue;
      const cat = String(item.category || 'fact').toLowerCase();

      if (cat === 'name') {
        const m = factText.match(/(?:name\s+is\s+|call\s+me\s+)(.+?)\.?$/i);
        if (m) {
          const extracted = m[1].trim().replace(/^(sir|ma'am|mr\.?|ms\.?|mrs\.?)\s+/i, '');
          if (extracted && !migrated.profile.name) migrated.profile.name = extracted;
        }
        migrated.facts.push({
          id: item.id || `mem-${crypto.randomBytes(3).toString('hex')}`,
          text: factText,
          tags: ['name'],
          createdAt: item.createdAt || new Date().toISOString(),
        });
      } else if (cat === 'preference') {
        migrated.preferences.push({
          id: item.id || `pref-${crypto.randomBytes(3).toString('hex')}`,
          text: factText,
          createdAt: item.createdAt || new Date().toISOString(),
        });
      } else if (cat === 'person' || cat === 'people') {
        migrated.people.push({
          id: item.id || `ppl-${crypto.randomBytes(3).toString('hex')}`,
          name: factText.split(/\s+/).slice(0, 2).join(' '),
          notes: factText,
          createdAt: item.createdAt || new Date().toISOString(),
        });
      } else {
        migrated.facts.push({
          id: item.id || `mem-${crypto.randomBytes(3).toString('hex')}`,
          text: factText,
          tags: cat ? [cat] : [],
          createdAt: item.createdAt || new Date().toISOString(),
        });
      }
    }
    writeJsonAtomic('memory.json', migrated);
    return migrated;
  }

  if (!raw || typeof raw !== 'object') return def;

  return {
    profile: {
      name: typeof raw.profile?.name === 'string' ? raw.profile.name : '',
      title: typeof raw.profile?.title === 'string' ? raw.profile.title : def.profile.title,
      city: typeof raw.profile?.city === 'string' ? raw.profile.city : '',
      timezone: typeof raw.profile?.timezone === 'string' && raw.profile.timezone
        ? raw.profile.timezone
        : def.profile.timezone,
    },
    facts: Array.isArray(raw.facts) ? raw.facts : [],
    preferences: Array.isArray(raw.preferences) ? raw.preferences : [],
    people: Array.isArray(raw.people) ? raw.people : [],
  };
}

export function writeMemoryStore(store) {
  const normalized = {
    profile: {
      name: String(store.profile?.name || '').trim().slice(0, 80),
      title: ['sir', "ma'am", 'none', ''].includes(String(store.profile?.title || ''))
        ? String(store.profile?.title || '')
        : 'none',
      city: String(store.profile?.city || '').trim().slice(0, 80),
      timezone: String(store.profile?.timezone || '').trim().slice(0, 64) ||
        Intl.DateTimeFormat().resolvedOptions().timeZone ||
        'UTC',
    },
    facts: Array.isArray(store.facts) ? store.facts.slice(0, 200) : [],
    preferences: Array.isArray(store.preferences) ? store.preferences.slice(0, 100) : [],
    people: Array.isArray(store.people) ? store.people.slice(0, 100) : [],
  };
  writeJsonAtomic('memory.json', normalized);
  return normalized;
}

export function readReminders() {
  const raw = readJsonSafe('reminders.json', []);
  return Array.isArray(raw) ? raw : [];
}

export function writeReminders(list) {
  const clean = Array.isArray(list) ? list.slice(0, 200) : [];
  writeJsonAtomic('reminders.json', clean);
  return clean;
}

export function readEvents() {
  const raw = readJsonSafe('events.json', []);
  return Array.isArray(raw) ? raw : [];
}

export function writeEvents(list) {
  const clean = Array.isArray(list) ? list.slice(0, 200) : [];
  writeJsonAtomic('events.json', clean);
  return clean;
}

export function readTasks() {
  const raw = readJsonSafe('tasks.json', []);
  return Array.isArray(raw) ? raw : [];
}

export function writeTasks(list) {
  const clean = Array.isArray(list) ? list.slice(0, 200) : [];
  writeJsonAtomic('tasks.json', clean);
  return clean;
}

export function readSettings() {
  const def = createDefaultSettings();
  const raw = readJsonSafe('settings.json', def);
  return {
    features: {
      memory: raw?.features?.memory !== false,
      reminders: raw?.features?.reminders !== false,
      web_search: raw?.features?.web_search !== false,
      image_generation: raw?.features?.image_generation !== false,
      utilities: raw?.features?.utilities !== false,
      screen_vision: raw?.features?.screen_vision !== false,
      desktop_control: raw?.features?.desktop_control !== false,
    },
    proactiveSpeech: raw?.proactiveSpeech !== false,
    doNotDisturb: Boolean(raw?.doNotDisturb),
  };
}

export function writeSettings(next) {
  const current = readSettings();
  const merged = {
    features: {
      memory: next?.features?.memory !== undefined ? Boolean(next.features.memory) : current.features.memory,
      reminders: next?.features?.reminders !== undefined ? Boolean(next.features.reminders) : current.features.reminders,
      web_search: next?.features?.web_search !== undefined ? Boolean(next.features.web_search) : current.features.web_search,
      image_generation:
        next?.features?.image_generation !== undefined
          ? Boolean(next.features.image_generation)
          : current.features.image_generation,
      utilities: next?.features?.utilities !== undefined ? Boolean(next.features.utilities) : current.features.utilities,
      screen_vision:
        next?.features?.screen_vision !== undefined ? Boolean(next.features.screen_vision) : current.features.screen_vision,
      desktop_control:
        next?.features?.desktop_control !== undefined
          ? Boolean(next.features.desktop_control)
          : current.features.desktop_control,
    },
    proactiveSpeech:
      next?.proactiveSpeech !== undefined ? Boolean(next.proactiveSpeech) : current.proactiveSpeech,
    doNotDisturb: next?.doNotDisturb !== undefined ? Boolean(next.doNotDisturb) : current.doNotDisturb,
  };
  writeJsonAtomic('settings.json', merged);
  return merged;
}

/**
 * Privacy export: returns all user personal data stored locally.
 */
export function exportAllUserData() {
  return {
    exportedAt: new Date().toISOString(),
    memory: readMemoryStore(),
    reminders: readReminders(),
    events: readEvents(),
    tasks: readTasks(),
    settings: readSettings(),
  };
}

/**
 * Selective deletion of a category ('memory' | 'reminders' | 'events' | 'tasks' | 'all').
 */
export function deleteUserData(scope = 'all') {
  if (scope === 'memory' || scope === 'all') {
    writeMemoryStore(createDefaultMemory());
  }
  if (scope === 'reminders' || scope === 'all') {
    writeReminders([]);
  }
  if (scope === 'events' || scope === 'all') {
    writeEvents([]);
  }
  if (scope === 'tasks' || scope === 'all') {
    writeTasks([]);
  }
  return exportAllUserData();
}
