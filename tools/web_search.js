/**
 * Phase 1 Tool: Web Search With Verified Sources (web_search)
 * Provider priority:
 *   1. Brave Search API (BRAVE_SEARCH_API_KEY)
 *   2. Google Programmable Search (GOOGLE_CSE_API_KEY + GOOGLE_CSE_CX)
 *   3. Wikipedia OpenSearch + Summary API (zero-key fallback)
 * Strictly validates returned URLs (http/https only) and extracts clean human site names.
 */

import { sanitizeHttpUrl, sanitizeText } from '../lib/safety.js';
import { searchLookupCache, truncateToolResult } from '../lib/cost-guard.js';

async function fetchWithTimeout(url, options = {}, timeoutMs = 5000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

export function friendlySiteName(rawUrl, fallback = '') {
  try {
    const host = new URL(rawUrl).hostname.replace(/^www\./i, '');
    const map = {
      'bbc.com': 'the BBC',
      'bbc.co.uk': 'the BBC',
      'en.wikipedia.org': 'Wikipedia',
      'wikipedia.org': 'Wikipedia',
      'nasa.gov': 'NASA',
      'science.nasa.gov': 'NASA',
      'reuters.com': 'Reuters',
      'apnews.com': 'Associated Press',
      'nytimes.com': 'The New York Times',
      'theguardian.com': 'The Guardian',
      'nature.com': 'Nature',
      'github.com': 'GitHub',
      'developer.mozilla.org': 'MDN Web Docs',
      'who.int': 'the World Health Organization',
      'nationalgeographic.com': 'National Geographic',
      'youtube.com': 'YouTube',
    };
    if (map[host]) return map[host];
    const base = host.split('.')[0];
    return base ? base.charAt(0).toUpperCase() + base.slice(1) : fallback || host;
  } catch {
    return fallback || 'Web source';
  }
}

async function searchBrave(query, apiKey) {
  const res = await fetchWithTimeout(
    `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=5`,
    {
      headers: {
        Accept: 'application/json',
        'X-Subscription-Token': apiKey,
      },
    }
  );
  if (!res.ok) throw new Error(`Brave Search error (${res.status})`);
  const json = await res.json();
  const items = json.web?.results || [];
  return items
    .map((r) => {
      const url = sanitizeHttpUrl(r.url);
      if (!url) return null;
      return {
        title: sanitizeText(r.title || query, 140),
        snippet: sanitizeText(r.description || '', 320),
        siteName: friendlySiteName(url, r.profile?.name),
        url,
      };
    })
    .filter(Boolean)
    .slice(0, 4);
}

async function searchGoogleCSE(query, apiKey, cx) {
  const res = await fetchWithTimeout(
    `https://www.googleapis.com/customsearch/v1?key=${encodeURIComponent(apiKey)}&cx=${encodeURIComponent(cx)}&q=${encodeURIComponent(query)}&num=5`,
    { headers: { Accept: 'application/json' } }
  );
  if (!res.ok) throw new Error(`Google Search error (${res.status})`);
  const json = await res.json();
  const items = json.items || [];
  return items
    .map((r) => {
      const url = sanitizeHttpUrl(r.link);
      if (!url) return null;
      return {
        title: sanitizeText(r.title || query, 140),
        snippet: sanitizeText(r.snippet || '', 320),
        siteName: friendlySiteName(url, r.displayLink),
        url,
      };
    })
    .filter(Boolean)
    .slice(0, 4);
}

async function searchWikipedia(query) {
  const headers = { 'User-Agent': 'AriaVoiceAgent/2.0 (local-assistant)', Accept: 'application/json' };
  const res = await fetchWithTimeout(
    `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=4&format=json`,
    { headers }
  );
  if (!res.ok) throw new Error(`Wikipedia search error (${res.status})`);
  const json = await res.json();
  const hits = json.query?.search || [];

  const results = [];
  for (const item of hits.slice(0, 4)) {
    const title = sanitizeText(item.title || '', 120);
    const url = sanitizeHttpUrl(`https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/\s+/g, '_'))}`);
    if (!url) continue;
    results.push({
      title,
      snippet: sanitizeText(String(item.snippet || '').replace(/<[^>]+>/g, ''), 320),
      siteName: 'Wikipedia',
      url,
    });
  }
  return results;
}

export const webSearchTools = [
  {
    feature: 'web_search',
    icon: 'search',
    slowFiller: 'One sec, checking that.',
    schema: {
      name: 'web_search',
      description:
        'Search the live web with verified sources (Brave Search, Google Programmable Search, or Wikipedia fallback). Summarize in your own words, name the source sites aloud, and offer to open a verified result.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Concise search query.' },
        },
        required: ['query'],
      },
    },
    async execute(args, ctx) {
      const query = sanitizeText(args.query || '', 240);
      if (!query) return { ok: false, data: { error: 'A search query is required.' } };

      const cacheKey = query.toLowerCase().trim();
      const cached = searchLookupCache.get(cacheKey);
      if (cached) {
        if (ctx?.session) ctx.session.lastSearchResults = cached.results;
        return { ok: true, data: { ...cached, fromCache: true } };
      }

      const braveKey = ctx?.config?.braveSearchKey || '';
      const googleCseKey = ctx?.config?.googleCseKey || '';
      const googleCseCx = ctx?.config?.googleCseCx || '';

      let provider = 'wikipedia';
      let results = [];

      if (braveKey) {
        try {
          results = await searchBrave(query, braveKey);
          provider = 'brave';
        } catch {
          // Fall through to next provider
        }
      }

      if (results.length === 0 && googleCseKey && googleCseCx) {
        try {
          results = await searchGoogleCSE(query, googleCseKey, googleCseCx);
          provider = 'google_cse';
        } catch {
          // Fall through to Wikipedia
        }
      }

      if (results.length === 0) {
        try {
          results = await searchWikipedia(query);
          provider = 'wikipedia';
        } catch {
          return {
            ok: false,
            data: { error: `I couldn't reach search sources right now for "${query}".` },
          };
        }
      }

      if (results.length === 0) {
        return {
          ok: false,
          data: { error: `No verified web results turned up for "${query}".` },
        };
      }

      // Record verified URLs in session so open_link only opens verified results when offered
      if (ctx?.session) {
        ctx.session.lastSearchResults = results;
      }

      const outData = truncateToolResult('web_search', {
        query,
        provider,
        results,
      });
      searchLookupCache.set(cacheKey, outData);

      return {
        ok: true,
        data: outData,
      };
    },
  },
];
