/**
 * Phase 1 Tool: Long-Term Memory (remember, recall, forget, list_memories)
 * Schema: data/memory.json -> { profile: { name, title, city, timezone }, facts: [], preferences: [], people: [] }
 * Never stores secrets, passwords, API keys, or payment credentials.
 * Injects profile + top 10 most relevant facts into each LLM call.
 */

import crypto from 'node:crypto';
import { readMemoryStore, writeMemoryStore } from '../lib/store.js';
import { containsSecret, sanitizeText } from '../lib/safety.js';
import { isValidTimezone } from '../lib/time-parser.js';

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2);
}

/**
 * Ranks all saved facts, preferences, and people against the current user message
 * and returns the user's profile plus up to 10 most relevant items for prompt injection.
 */
export function selectRelevantMemoryContext(userQuery = '', limit = 10) {
  const store = readMemoryStore();
  const queryTokens = new Set(tokenize(userQuery));

  const pool = [
    ...store.facts.map((f) => ({ id: f.id, kind: 'fact', text: f.text, createdAt: f.createdAt })),
    ...store.preferences.map((p) => ({ id: p.id, kind: 'preference', text: p.text, createdAt: p.createdAt })),
    ...store.people.map((p) => ({
      id: p.id,
      kind: 'person',
      text: p.relation ? `${p.name} (${p.relation}): ${p.notes || ''}`.trim() : `${p.name}: ${p.notes || ''}`.trim(),
      createdAt: p.createdAt,
    })),
  ];

  const scored = pool.map((entry, idx) => {
    const words = tokenize(entry.text);
    let score = 0;
    for (const w of words) {
      if (queryTokens.has(w)) score += 3;
    }
    // Slight recency boost so newly learned facts surface when query has no keyword overlap
    score += Math.max(0, 1 - idx * 0.02);
    return { ...entry, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return {
    profile: store.profile,
    topItems: scored.slice(0, limit),
    totalCount: pool.length,
  };
}

export const memoryTools = [
  {
    feature: 'memory',
    icon: 'memory',
    schema: {
      name: 'remember',
      description:
        'Save lasting personal information about the user (name, title, city, timezone, facts, preferences, goals, projects, or people). NEVER store passwords, API keys, PINs, or secrets.',
      parameters: {
        type: 'object',
        properties: {
          text: {
            type: 'string',
            description: 'Concise fact, preference, goal, or note to remember (e.g. "Prefers dark roast coffee").',
          },
          category: {
            type: 'string',
            enum: ['fact', 'preference', 'person', 'profile'],
            description: 'Category to store under: fact, preference, person, or profile.',
          },
          personName: {
            type: 'string',
            description: 'Required when category is "person": name of the person.',
          },
          relation: {
            type: 'string',
            description: 'Optional relationship when category is "person" (e.g. "sister", "manager").',
          },
          profileField: {
            type: 'string',
            enum: ['name', 'title', 'city', 'timezone'],
            description: 'When category is "profile", which profile field to update.',
          },
          profileValue: {
            type: 'string',
            description: 'New value for the profile field.',
          },
        },
      },
    },
    needsConfirmation(args) {
      if (args.category === 'profile' && args.profileField) {
        const store = readMemoryStore();
        const existing = store.profile[args.profileField];
        if (existing && existing.toLowerCase() !== String(args.profileValue || '').trim().toLowerCase()) {
          return {
            summary: `update your saved ${args.profileField} from "${existing}" to "${args.profileValue}"`,
            actionLabel: 'Update Profile',
          };
        }
      }
      return null;
    },
    async execute(args) {
      const text = sanitizeText(args.text || args.fact || '', 240);
      const profileVal = sanitizeText(args.profileValue || '', 120);
      const combined = `${text} ${profileVal} ${args.personName || ''}`;

      if (containsSecret(combined)) {
        return {
          ok: false,
          data: {
            error: 'I never store passwords, PINs, API keys, or sensitive credentials for your privacy.',
            blockedSecret: true,
          },
        };
      }

      const store = readMemoryStore();
      const category = String(args.category || 'fact').toLowerCase();

      if (category === 'profile' && args.profileField) {
        const field = String(args.profileField);
        const val = sanitizeText(args.profileValue || text, 80);
        if (!val) return { ok: false, data: { error: `A value for ${field} is required.` } };
        if (field === 'timezone' && !isValidTimezone(val)) {
          return { ok: false, data: { error: `"${val}" is not a valid IANA timezone like "Asia/Manila" or "America/New_York".` } };
        }
        store.profile[field] = val;
        writeMemoryStore(store);
        return {
          ok: true,
          data: { action: 'profile_updated', field, value: val, profile: store.profile },
        };
      }

      if (category === 'person') {
        const personName = sanitizeText(args.personName || text.split(/\s+/).slice(0, 2).join(' '), 80);
        const relation = sanitizeText(args.relation || '', 60);
        const notes = text || `${personName}${relation ? ` (${relation})` : ''}`;
        if (!personName) return { ok: false, data: { error: 'Person name is required.' } };

        const existing = store.people.find((p) => p.name.toLowerCase() === personName.toLowerCase());
        if (existing) {
          existing.notes = notes;
          if (relation) existing.relation = relation;
          existing.updatedAt = new Date().toISOString();
          writeMemoryStore(store);
          return { ok: true, data: { action: 'person_updated', person: existing } };
        }
        const entry = {
          id: `ppl-${crypto.randomBytes(3).toString('hex')}`,
          name: personName,
          relation,
          notes,
          createdAt: new Date().toISOString(),
        };
        store.people.unshift(entry);
        writeMemoryStore(store);
        return { ok: true, data: { action: 'remember', category: 'person', item: entry } };
      }

      if (!text) {
        return { ok: false, data: { error: 'Please provide what you would like me to remember.' } };
      }

      if (category === 'preference') {
        const dup = store.preferences.find((p) => p.text.toLowerCase() === text.toLowerCase());
        if (dup) return { ok: true, data: { action: 'already_known', item: dup } };
        const entry = {
          id: `pref-${crypto.randomBytes(3).toString('hex')}`,
          text,
          createdAt: new Date().toISOString(),
        };
        store.preferences.unshift(entry);
        writeMemoryStore(store);
        return { ok: true, data: { action: 'remember', category: 'preference', item: entry } };
      }

      const dup = store.facts.find((f) => f.text.toLowerCase() === text.toLowerCase());
      if (dup) return { ok: true, data: { action: 'already_known', item: dup } };

      const entry = {
        id: `mem-${crypto.randomBytes(3).toString('hex')}`,
        text,
        createdAt: new Date().toISOString(),
      };
      store.facts.unshift(entry);
      writeMemoryStore(store);
      return { ok: true, data: { action: 'remember', category: 'fact', item: entry } };
    },
  },
  {
    feature: 'memory',
    icon: 'memory',
    schema: {
      name: 'recall',
      description: 'Search saved personal memory (profile, facts, preferences, and people) by keyword or topic.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Topic, name, or keyword to look up in memory.' },
        },
        required: ['query'],
      },
    },
    async execute(args) {
      const query = sanitizeText(args.query || '', 160);
      if (!query) return { ok: false, data: { error: 'Search query is required.' } };
      const qLower = query.toLowerCase();
      const store = readMemoryStore();
      const matches = [];

      for (const [k, v] of Object.entries(store.profile)) {
        if (v && (k.includes(qLower) || v.toLowerCase().includes(qLower))) {
          matches.push({ kind: 'profile', field: k, text: `${k}: ${v}` });
        }
      }
      for (const f of store.facts) {
        if (f.text.toLowerCase().includes(qLower)) {
          matches.push({ kind: 'fact', id: f.id, text: f.text });
        }
      }
      for (const p of store.preferences) {
        if (p.text.toLowerCase().includes(qLower)) {
          matches.push({ kind: 'preference', id: p.id, text: p.text });
        }
      }
      for (const person of store.people) {
        const blob = `${person.name} ${person.relation || ''} ${person.notes || ''}`.toLowerCase();
        if (blob.includes(qLower)) {
          matches.push({ kind: 'person', id: person.id, text: `${person.name}: ${person.notes}` });
        }
      }

      return {
        ok: true,
        data: { query, matches: matches.slice(0, 12), profile: store.profile },
      };
    },
  },
  {
    feature: 'memory',
    icon: 'memory',
    schema: {
      name: 'forget',
      description: 'Delete a saved fact, preference, or person from memory. Requires user confirmation before deleting.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Keyword or phrase matching the memory to remove.' },
          id: { type: 'string', description: 'Optional exact memory item ID.' },
        },
        required: ['query'],
      },
    },
    needsConfirmation(args) {
      const target = sanitizeText(args.query || args.id || '', 120);
      return {
        summary: `forget your saved memory matching "${target}"`,
        actionLabel: 'Forget',
      };
    },
    async execute(args) {
      const query = sanitizeText(args.query || '', 160).toLowerCase();
      const id = sanitizeText(args.id || '', 64);
      if (!query && !id) return { ok: false, data: { error: 'Specify what to forget.' } };

      const store = readMemoryStore();
      const removed = [];

      const filterList = (list, textFn) =>
        list.filter((item) => {
          const hit = (id && item.id === id) || (query && textFn(item).toLowerCase().includes(query));
          if (hit) {
            removed.push(item);
            return false;
          }
          return true;
        });

      store.facts = filterList(store.facts, (x) => x.text || '');
      store.preferences = filterList(store.preferences, (x) => x.text || '');
      store.people = filterList(store.people, (x) => `${x.name} ${x.relation || ''} ${x.notes || ''}`);

      if (removed.length === 0) {
        return { ok: false, data: { error: `No saved memory matched "${args.query || id}".` } };
      }

      writeMemoryStore(store);
      return { ok: true, data: { action: 'forget', removedCount: removed.length, removed } };
    },
  },
  {
    feature: 'memory',
    icon: 'memory',
    schema: {
      name: 'list_memories',
      description: 'List the user profile and saved facts, preferences, and people stored in local memory.',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
    async execute() {
      const store = readMemoryStore();
      return {
        ok: true,
        data: {
          profile: store.profile,
          facts: store.facts.slice(0, 20),
          preferences: store.preferences.slice(0, 20),
          people: store.people.slice(0, 20),
          counts: {
            facts: store.facts.length,
            preferences: store.preferences.length,
            people: store.people.length,
          },
        },
      };
    },
  },
];
