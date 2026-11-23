/**
 * Phase 1 Tool: Open Verified Link (open_link)
 * Enforces URL scheme whitelist (http/https only) and explicit user confirmation
 * (voice or Open / Not now button) before opening any link.
 */

import { sanitizeHttpUrl, sanitizeText } from '../lib/safety.js';
import { friendlySiteName } from './web_search.js';

export const openLinkTools = [
  {
    feature: 'web_search',
    icon: 'link',
    schema: {
      name: 'open_link',
      description:
        'Open a verified http or https URL in the user browser. Requires explicit user confirmation via voice or button first. Never invent a URL.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Verified http:// or https:// URL from web_search.' },
          siteName: { type: 'string', description: 'Friendly human name of the site (e.g. "Wikipedia", "the BBC").' },
        },
        required: ['url'],
      },
    },
    needsConfirmation(args) {
      const safeUrl = sanitizeHttpUrl(args.url);
      if (!safeUrl) return null; // Let execute return clean validation error
      const name = sanitizeText(args.siteName || '', 80) || friendlySiteName(safeUrl);
      return {
        summary: `open ${name}`,
        actionLabel: 'Open',
        cancelLabel: 'Not now',
        kind: 'open_link',
        url: safeUrl,
        siteName: name,
      };
    },
    async execute(args) {
      const safeUrl = sanitizeHttpUrl(args.url);
      if (!safeUrl) {
        return {
          ok: false,
          data: { error: 'Only valid http or https links can be opened.' },
        };
      }
      const siteName = sanitizeText(args.siteName || '', 80) || friendlySiteName(safeUrl);
      return {
        ok: true,
        data: {
          url: safeUrl,
          siteName,
          opened: true,
        },
      };
    },
  },
];
