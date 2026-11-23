/**
 * Fast-path intents: unambiguous spoken commands that are routed straight to a tool WITHOUT a round trip
 * through the LLM. This is what makes "open Notepad" and "draw a cat" feel instant.
 *
 * Only clear, allow-listed commands match. Anything else returns null and goes to the normal LLM flow.
 */

import { resolveApp, resolveFolder, sanitizeTypedText } from './desktop.js';

const LEAD =
  /^(?:(?:(?:hey|ok|okay|yo|hi|hello)\s+)?(?:aria[,:\s-]*)+)?(?:please\s+)?(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?)?(?:i\s+(?:want|need)(?:\s+you)?\s+to\s+)?(?:go\s+ahead\s+and\s+)?/i;
const TRAIL = /(?:\s+(?:for\s+me|please|now|right\s+now|quickly|real\s+quick))+$/i;

const KNOWN_STYLES = [
  'photorealistic',
  'cinematic',
  'digital art',
  'watercolor',
  'oil painting',
  'anime',
  'minimalist',
  'cyberpunk',
  'sketch',
  '3d render',
  'surreal',
];

function cleanName(s) {
  return String(s || '')
    .replace(TRAIL, '')
    .replace(/^(?:up\s+)?(?:the\s+|my\s+|a\s+)?/i, '')
    .replace(/\s+(?:app|application|program|folder|directory)$/i, '')
    .trim();
}

function matchOpen(text) {
  // Direct tab opening commands: "open a new tab", "open new tab", "open tab", "new tab"
  if (/^(?:open\s+(?:a\s+)?(?:new\s+)?tab|new\s+tab)$/i.test(text.trim())) {
    return { tool: 'open_tab', args: {}, label: 'open new tab' };
  }

  const m = text.match(/^(?:open|launch|start|run|bring\s+up|fire\s+up|navigate\s+to|browse\s+to|go\s+to)\s+(?:up\s+)?(.+)$/i);
  if (!m) return null;

  let target = m[1].trim();
  let thenType = '';
  const t = target.match(/^(.+?)\s+(?:and|then)\s+(?:then\s+)?(?:type|write|put|enter)\s+(?:the\s+(?:words?|text)\s+)?(.+)$/i);
  if (t) {
    target = t[1];
    thenType = t[2].replace(/^["'“”]+|["'“”]+$/g, '').trim();
  }

  // Handle "a new tab for [site]" or "a tab for [site]" or "tab for [site]"
  target = target.replace(/^(?:a\s+)?(?:new\s+)?tab\s+(?:for|of|with)\s+/i, '');
  // Handle "link to [site]" or "website of [site]"
  target = target.replace(/^(?:the\s+)?(?:link\s+(?:to|for)\s+|website\s+(?:of|for)\s+)/i, '');
  // Handle trailing "in a new tab", "in new tab", "tab", "website", "site", "link", "page"
  target = target.replace(/\s+(?:in\s+(?:a\s+)?new\s+tab|tab|website|site|link|page)$/i, '');

  const name = cleanName(target);
  if (!name) return null;

  const wantsFolder = /\b(folder|directory)\b/i.test(target);
  const app = resolveApp(name);
  const folder = resolveFolder(name);

  if (folder && (wantsFolder || !app)) {
    return { tool: 'open_folder', args: { name: folder.id }, label: folder.label };
  }
  if (app) {
    const args = { name: app.id };
    const typed = sanitizeTypedText(thenType);
    if (typed) args.thenType = typed;
    return { tool: 'open_app', args, label: app.label };
  }
  return null;
}

function matchImage(text) {
  let prompt = '';
  let matched = false;
  const a = text.match(
    /^(?:generate|create|make|draw|paint|render|design|produce)\s+(?:(?:for|on|to)\s+me\s+)?(?:me\s+)?(?:an?\s+|the\s+|some\s+)?(?:(?:new|nice|cool|beautiful|realistic|ai|high[\s-]quality|detailed)\s+)*(?:image|picture|photo|photograph|pic|art|artwork|illustration|wallpaper|logo|drawing|painting|portrait|poster)s?\b\s*(?:(?:for|on|about)\s+me\b)?\s*(?:of|showing|with|about|depicting|for)?\s*(.*)$/i
  );
  if (a) {
    matched = true;
    prompt = a[1];
  } else {
    const b = text.match(/^(?:draw|paint|sketch|illustrate|imagine)\s+(?:me\s+)?(.+)$/i);
    if (b) {
      matched = true;
      prompt = b[1];
    }
  }

  if (!matched) return null;

  prompt = String(prompt || '').replace(TRAIL, '').trim();
  if (!prompt) return null;

  if (/^(?:me|for me|on me|of me)$/i.test(prompt)) {
    prompt = 'a futuristic cybernetic avatar portrait of a modern user in vivid neon lighting';
  } else if (/^(?:of|on|for|about)\s+me\s*(?:of|showing|with|depicting)?\s*(.*)$/i.test(prompt)) {
    const rest = prompt.replace(/^(?:of|on|for|about)\s+me\s*(?:of|showing|with|depicting)?\s*/i, '').trim();
    prompt = rest || 'a futuristic cybernetic avatar portrait of a modern user in vivid neon lighting';
  }
  if (prompt.length < 3) return null;

  const lower = prompt.toLowerCase();
  const size = /\b(landscape|widescreen|wide)\b/.test(lower)
    ? 'landscape'
    : /\b(portrait|tall|vertical)\b/.test(lower)
      ? 'portrait'
      : 'square';
  const style = KNOWN_STYLES.find((s) => lower.includes(s));

  const args = { prompt, size };
  if (style) args.style = style;
  return { tool: 'generate_image', args, label: 'image' };
}

function matchClose(text) {
  if (/^(?:close|exit|shut)\s+(?:the\s+|this\s+)?tab$/i.test(text)) {
    return { tool: 'close_tab', args: {}, label: 'close tab' };
  }
  if (/^(?:close|exit|shut|quit)\s+(?:the\s+|this\s+)?window$/i.test(text)) {
    return { tool: 'close_window', args: {}, label: 'close window' };
  }
  const m = text.match(/^(?:close|exit|shut|quit)\s+(.+)$/i);
  if (m) {
    const target = cleanName(m[1]);
    const app = resolveApp(target);
    if (app) {
      return { tool: 'close_window', args: { title: app.label }, label: `close ${app.label}` };
    }
  }
  return null;
}

function matchStop(text) {
  if (/^(?:(?:hey\s+)?aria\s+)?(?:stop(?:\s+speaking|\s+talking)?|quiet|be quiet|shut up|cancel|hold on|pause|hush)$/i.test(text.trim())) {
    return { tool: 'stop_action', args: {}, label: 'stop' };
  }
  return null;
}

function matchCheckScreen(text) {
  if (/^(?:check|inspect|list|what(?:'s|\s+is)\s+on)\s+(?:my\s+|the\s+)?desktop$/i.test(text.trim())) {
    return { tool: 'list_desktop_files', args: {}, label: 'desktop files' };
  }
  if (/^(?:check|look at|inspect|what(?:'s|\s+is)\s+on)\s+(?:my\s+|the\s+)?(?:screen|monitor)$/i.test(text.trim())) {
    return { tool: 'look_at_screen', args: { question: 'describe what is currently on the screen' }, label: 'screen vision' };
  }
  return null;
}

/**
 * @returns {null | {tool: string, args: object, label: string}}
 */
export function matchFastIntent(message, features = {}) {
  const raw = String(message || '').trim().replace(/[.!?]+$/, '');
  if (!raw || raw.length > 400) return null;
  const text = raw.replace(LEAD, '').trim();
  if (!text) return null;

  const stop = matchStop(text);
  if (stop) return stop;

  if (features.desktop_control !== false) {
    const open = matchOpen(text);
    if (open) return open;
    const close = matchClose(text);
    if (close) return close;
  }
  if (features.screen_vision !== false) {
    const screen = matchCheckScreen(text);
    if (screen) return screen;
  }
  if (features.image_generation !== false) {
    const img = matchImage(text);
    if (img) return img;
  }
  return null;
}
