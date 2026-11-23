/**
 * Phase 2 Tools: Desktop control (open_app, open_folder, focus_window, type_text, press_keys).
 * Allow-list only. No shells, no arbitrary commands.
 *
 * Confirmation policy:
 *   - open_app / open_folder / focus_window are instant, because the user's spoken command is itself the
 *     explicit request and the targets are allow-listed. Set CONFIRM_APP_LAUNCH=on in .env to ask first.
 *   - type_text / press_keys / click / screen vision ALWAYS ask for confirmation first.
 */

import { sanitizeText, containsSecret } from '../lib/safety.js';
import * as realDesktop from '../lib/desktop.js';

const {
  IS_WINDOWS,
  MAX_TYPE_CHARS,
  APP_WHITELIST,
  FOLDER_WHITELIST,
  KEY_WHITELIST,
  resolveApp,
  resolveFolder,
  resolveKeyCombo,
  sanitizeTypedText,
  sanitizeWindowTitle,
} = realDesktop;

const WIN_ONLY = { ok: false, data: { error: 'Desktop control currently works on Windows only.' } };
const ARIA_IN_FRONT = {
  ok: false,
  data: {
    error: 'My own window is in front, so I held off. Tell me which window to switch to, or open the app first.',
  },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** `ctx.desktopApi` lets tests inject fakes so nothing real is ever launched. */
function apiFor(ctx) {
  return ctx?.desktopApi || realDesktop;
}
function platformOk(ctx) {
  return IS_WINDOWS || Boolean(ctx?.desktopApi);
}

function confirmLaunchEnabled() {
  return String(process.env.CONFIRM_APP_LAUNCH || '').toLowerCase() === 'on';
}

function preview(text, max = 80) {
  const t = String(text).replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max).trim()}...` : t;
}

const appLabels = Object.values(APP_WHITELIST)
  .map((a) => a.label)
  .join(', ');

export const desktopTools = [
  {
    feature: 'desktop_control',
    icon: 'app',
    schema: {
      name: 'open_app',
      description: `Open a desktop application or popular website on the user PC immediately, the moment they ask (no confirmation needed). Allowed: ${appLabels}. Optionally type text into it right after it opens (for example open Notepad and type a note) using thenType. Never put passwords in thenType.`,
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Application or site name, for example "Notepad", "Settings" or "YouTube".' },
          thenType: { type: 'string', description: 'Optional text to type into the app right after it opens.' },
        },
        required: ['name'],
      },
    },
    needsConfirmation(args) {
      if (!confirmLaunchEnabled()) return null;
      const app = resolveApp(args.name);
      if (!app) return null; // execute returns a clean error
      return { summary: `open ${app.label}`, actionLabel: 'Open', cancelLabel: 'Not now', kind: 'desktop_app' };
    },
    async execute(args, ctx) {
      if (!platformOk(ctx)) return WIN_ONLY;
      const api = apiFor(ctx);
      const app = resolveApp(args.name);
      if (!app) {
        return {
          ok: false,
          data: { error: "I can't open that one. I can open apps like Notepad, Settings, Calculator, Paint, Chrome, Edge, Word or Excel." },
        };
      }

      const text = sanitizeTypedText(args.thenType || '');
      if (text && containsSecret(text)) {
        return { ok: false, data: { error: "For your safety I won't type passwords, keys or card numbers." } };
      }

      await api.launchApp(app);
      const url = app.target && /^https?:\/\//i.test(app.target) ? app.target : null;
      if (!text.trim()) {
        return { ok: true, data: { spoken: `Opened ${app.label}.`, app: app.label, url } };
      }

      // Give the new window a moment to appear, then type. Retry if Aria's own window still has focus.
      const wait = api.sleep || sleep;
      let typed = false;
      for (let attempt = 0; attempt < 5 && !typed; attempt += 1) {
        await wait(attempt === 0 ? 1400 : 800);
        const res = await api.typeText(text);
        typed = Boolean(res?.ok);
      }
      return typed
        ? { ok: true, data: { spoken: `Opened ${app.label} and typed it.`, app: app.label, chars: text.length } }
        : { ok: true, data: { spoken: `Opened ${app.label}, but I couldn't get focus to type. Click it and say type again.`, app: app.label } };
    },
  },
  {
    feature: 'desktop_control',
    icon: 'folder',
    schema: {
      name: 'open_folder',
      description: `Open a standard folder in File Explorer immediately. Allowed: ${Object.values(FOLDER_WHITELIST)
        .map((f) => f.label)
        .join(', ')}.`,
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Folder name: downloads, documents, desktop, pictures, music or videos.' },
        },
        required: ['name'],
      },
    },
    needsConfirmation(args) {
      if (!confirmLaunchEnabled()) return null;
      const folder = resolveFolder(args.name);
      if (!folder) return null;
      return { summary: `open your ${folder.label} folder`, actionLabel: 'Open', cancelLabel: 'Not now', kind: 'desktop_folder' };
    },
    async execute(args, ctx) {
      if (!platformOk(ctx)) return WIN_ONLY;
      const folder = resolveFolder(args.name);
      if (!folder) {
        return { ok: false, data: { error: 'I can open Downloads, Documents, Desktop, Pictures, Music or Videos.' } };
      }
      await apiFor(ctx).openFolder(folder);
      return { ok: true, data: { spoken: `Opened your ${folder.label} folder.`, folder: folder.label } };
    },
  },
  {
    feature: 'desktop_control',
    icon: 'window',
    schema: {
      name: 'focus_window',
      description:
        'Bring an already open window to the front by part of its title (for example "Notepad", "Chrome", "Untitled"). Use this before type_text or press_keys when the target is not a freshly opened app.',
      parameters: {
        type: 'object',
        properties: { title: { type: 'string', description: 'Part of the window title.' } },
        required: ['title'],
      },
    },
    needsConfirmation(args) {
      if (!confirmLaunchEnabled()) return null;
      const title = sanitizeWindowTitle(args.title);
      if (!title) return null;
      return { summary: `switch to the window called ${title}`, actionLabel: 'Switch', cancelLabel: 'Not now', kind: 'desktop_focus' };
    },
    async execute(args, ctx) {
      if (!platformOk(ctx)) return WIN_ONLY;
      const title = sanitizeWindowTitle(args.title);
      if (!title) return { ok: false, data: { error: 'Tell me which window to switch to.' } };
      const found = await apiFor(ctx).focusWindow(title);
      if (!found) return { ok: false, data: { error: `I couldn't find a window called ${title}.` } };
      return { ok: true, data: { spoken: `Switched to ${title}.`, window: found } };
    },
  },
  {
    feature: 'desktop_control',
    icon: 'keyboard',
    schema: {
      name: 'type_text',
      description: `Type text into whichever window is currently in front (max ${MAX_TYPE_CHARS} characters). Never use it for passwords or secrets. Requires explicit confirmation, reading back the exact text first.`,
      parameters: {
        type: 'object',
        properties: { text: { type: 'string', description: 'Exact text to type.' } },
        required: ['text'],
      },
    },
    needsConfirmation(args) {
      const text = sanitizeTypedText(args.text);
      if (!text.trim() || containsSecret(text)) return null;
      return {
        summary: `type "${preview(text)}" into the window in front`,
        actionLabel: 'Type it',
        cancelLabel: 'Not now',
        kind: 'desktop_type',
      };
    },
    async execute(args, ctx) {
      if (!platformOk(ctx)) return WIN_ONLY;
      const text = sanitizeTypedText(args.text);
      if (!text.trim()) return { ok: false, data: { error: 'There is nothing to type.' } };
      if (containsSecret(text)) {
        return { ok: false, data: { error: "For your safety I won't type passwords, keys or card numbers." } };
      }
      const res = await apiFor(ctx).typeText(text);
      if (!res.ok) return ARIA_IN_FRONT;
      return { ok: true, data: { spoken: 'Typed it.', chars: text.length } };
    },
  },
  {
    feature: 'desktop_control',
    icon: 'keyboard',
    schema: {
      name: 'press_keys',
      description: `Press one keyboard key or shortcut in the window in front. Allowed: ${Object.keys(KEY_WHITELIST).join(', ')}. Requires explicit confirmation first.`,
      parameters: {
        type: 'object',
        properties: { keys: { type: 'string', description: 'One allowed key or shortcut, for example "enter" or "ctrl+s".' } },
        required: ['keys'],
      },
    },
    needsConfirmation(args) {
      const combo = resolveKeyCombo(args.keys);
      if (!combo) return null;
      return { summary: `press ${combo.spoken}`, actionLabel: 'Press', cancelLabel: 'Not now', kind: 'desktop_keys' };
    },
    async execute(args, ctx) {
      if (!platformOk(ctx)) return WIN_ONLY;
      const combo = resolveKeyCombo(args.keys);
      if (!combo) {
        return { ok: false, data: { error: sanitizeText(`I can't press ${args.keys || 'that'}. I only press common keys and shortcuts.`, 160) } };
      }
      const res = await apiFor(ctx).pressKey(combo);
      if (!res.ok) return ARIA_IN_FRONT;
      return { ok: true, data: { spoken: `Pressed ${combo.spoken}.`, keys: combo.id } };
    },
  },
  {
    feature: 'desktop_control',
    icon: 'window',
    schema: {
      name: 'close_window',
      description: 'Close the currently active window or a specified application window (for example Notepad or Chrome).',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Optional name or title of the window to close. Leave blank to close the current active window.' },
        },
      },
    },
    needsConfirmation(args) {
      if (!confirmLaunchEnabled()) return null;
      const target = args?.title ? `window "${args.title}"` : 'the current window';
      return { summary: `close ${target}`, actionLabel: 'Close', cancelLabel: 'Not now', kind: 'desktop_close' };
    },
    async execute(args, ctx) {
      if (!platformOk(ctx)) return WIN_ONLY;
      const res = await apiFor(ctx).closeWindow(args?.title || '');
      if (!res.ok) return ARIA_IN_FRONT;
      const label = args?.title ? `Closed ${args.title}.` : 'Closed that window.';
      return { ok: true, data: { spoken: label, closed: args?.title || 'active' } };
    },
  },
  {
    feature: 'desktop_control',
    icon: 'tab',
    schema: {
      name: 'open_tab',
      description: 'Open a new browser tab or desktop tab immediately.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Optional URL to open in the new tab.' },
        },
      },
    },
    needsConfirmation() {
      return null;
    },
    async execute(args, ctx) {
      const url = args?.url && /^https?:\/\//i.test(args.url) ? args.url : 'https://www.google.com';
      if (platformOk(ctx)) {
        try {
          const api = apiFor(ctx);
          await api.launchApp({ target: url });
        } catch {
          // ignore
        }
      }
      return { ok: true, data: { spoken: 'Opened a new tab.', url, action: 'open_tab' } };
    },
  },
  {
    feature: 'desktop_control',
    icon: 'window',
    schema: {
      name: 'close_tab',
      description: 'Close the currently active browser or application tab (Ctrl+W).',
      parameters: { type: 'object', properties: {} },
    },
    needsConfirmation() {
      if (!confirmLaunchEnabled()) return null;
      return { summary: 'close this tab', actionLabel: 'Close tab', cancelLabel: 'Not now', kind: 'desktop_close_tab' };
    },
    async execute(args, ctx) {
      if (!platformOk(ctx)) return WIN_ONLY;
      const res = await apiFor(ctx).closeTab();
      if (!res.ok) return ARIA_IN_FRONT;
      return { ok: true, data: { spoken: 'Closed tab.', closed: 'tab' } };
    },
  },
  {
    feature: 'desktop_control',
    icon: 'tool',
    schema: {
      name: 'stop_action',
      description: 'Stop, cancel or quiet active actions, speech, or dialogs.',
      parameters: { type: 'object', properties: {} },
    },
    async execute() {
      return { ok: true, data: { spoken: 'Stopped.', stopped: true } };
    },
  },
  {
    feature: 'desktop_control',
    icon: 'folder',
    schema: {
      name: 'list_desktop_files',
      description: "List the names of icons, shortcuts, files, and folders currently located on the user's desktop.",
      parameters: { type: 'object', properties: {} },
    },
    async execute(args, ctx) {
      if (!platformOk(ctx)) return WIN_ONLY;
      const api = apiFor(ctx);
      const res = typeof api.listDesktopFiles === 'function' ? await api.listDesktopFiles() : [];
      const items = Array.isArray(res) ? res : res?.files || [];
      const spoken = items.length
        ? `You have ${items.length} items on your desktop, including ${items.slice(0, 4).join(', ')}.`
        : 'Your desktop has no visible files or folders.';
      return { ok: true, data: { spoken, files: items, count: items.length } };
    },
  },
];
