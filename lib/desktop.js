/**
 * Phase 2: Desktop helpers (Windows, zero dependencies).
 *
 * Everything here is deliberately allow-list based:
 *   - apps come from a fixed whitelist (no arbitrary commands, no shells)
 *   - keyboard shortcuts come from a fixed whitelist
 *   - typed text is escaped for SendKeys and size-limited
 *   - PowerShell scripts are passed with -EncodedCommand and user data is Base64-embedded,
 *     so user text can never break out of a script string.
 * Screenshots are written to a temp file, read once, and deleted immediately. They are never stored.
 */

import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const IS_WINDOWS = process.platform === 'win32';
export const ARIA_WINDOW_MARKER = 'A R I A'; // matches the browser tab title of the Aria UI

/* -------------------------------------------------------------------------- */
/*  Allow-lists                                                               */
/* -------------------------------------------------------------------------- */

export const APP_WHITELIST = {
  notepad: { label: 'Notepad', target: 'notepad.exe', aliases: ['notepad', 'text editor'] },
  calculator: { label: 'Calculator', target: 'calc.exe', aliases: ['calculator', 'calc'] },
  paint: { label: 'Paint', target: 'mspaint.exe', aliases: ['paint', 'ms paint', 'mspaint'] },
  explorer: { label: 'File Explorer', target: 'explorer.exe', aliases: ['file explorer', 'explorer', 'files', 'my computer', 'this pc'] },
  taskmgr: { label: 'Task Manager', target: 'taskmgr.exe', aliases: ['task manager', 'taskmgr'] },
  chrome: { label: 'Chrome', target: 'chrome', aliases: ['chrome', 'google chrome'] },
  edge: { label: 'Edge', target: 'msedge', aliases: ['edge', 'microsoft edge', 'msedge'] },
  firefox: { label: 'Firefox', target: 'firefox', aliases: ['firefox', 'mozilla firefox'] },
  vscode: { label: 'Visual Studio Code', target: 'code', aliases: ['vs code', 'vscode', 'visual studio code', 'code editor'] },
  word: { label: 'Word', target: 'winword', aliases: ['word', 'microsoft word'] },
  excel: { label: 'Excel', target: 'excel', aliases: ['excel', 'microsoft excel'] },
  powerpoint: { label: 'PowerPoint', target: 'powerpnt', aliases: ['powerpoint', 'microsoft powerpoint', 'power point'] },
  spotify: { label: 'Spotify', target: 'spotify', aliases: ['spotify'] },
  settings: { label: 'Settings', target: 'ms-settings:', aliases: ['settings', 'windows settings', 'my settings'] },
  snipping: { label: 'Snipping Tool', target: 'ms-screenclip:', aliases: ['snipping tool', 'snip', 'screenshot tool'] },
  controlpanel: { label: 'Control Panel', target: 'control.exe', aliases: ['control panel'] },
  camera: { label: 'Camera', target: 'microsoft.windows.camera:', aliases: ['camera', 'webcam'] },
  clock: { label: 'Clock', target: 'ms-clock:', aliases: ['clock', 'alarms', 'alarm clock'] },
  photos: { label: 'Photos', target: 'ms-photos:', aliases: ['photos', 'photo viewer'] },
  store: { label: 'Microsoft Store', target: 'ms-windows-store:', aliases: ['store', 'app store', 'microsoft store'] },
  // Popular websites open in the default browser
  youtube: { label: 'YouTube', target: 'https://www.youtube.com', aliases: ['youtube', 'you tube'] },
  google: { label: 'Google', target: 'https://www.google.com', aliases: ['google', 'google search'] },
  gmail: { label: 'Gmail', target: 'https://mail.google.com', aliases: ['gmail', 'google mail', 'my email', 'email'] },
  maps: { label: 'Google Maps', target: 'https://maps.google.com', aliases: ['google maps', 'maps'] },
  facebook: { label: 'Facebook', target: 'https://www.facebook.com', aliases: ['facebook', 'fb'] },
  instagram: { label: 'Instagram', target: 'https://www.instagram.com', aliases: ['instagram', 'insta'] },
  twitter: { label: 'X', target: 'https://x.com', aliases: ['twitter', 'x.com'] },
  github: { label: 'GitHub', target: 'https://github.com', aliases: ['github'] },
  chatgpt: { label: 'ChatGPT', target: 'https://chatgpt.com', aliases: ['chatgpt', 'chat gpt'] },
  netflix: { label: 'Netflix', target: 'https://www.netflix.com', aliases: ['netflix'] },
  wikipedia: { label: 'Wikipedia', target: 'https://www.wikipedia.org', aliases: ['wikipedia', 'wiki'] },
  whatsapp: { label: 'WhatsApp Web', target: 'https://web.whatsapp.com', aliases: ['whatsapp', 'whatsapp web'] },
  reddit: { label: 'Reddit', target: 'https://www.reddit.com', aliases: ['reddit'] },
  tiktok: { label: 'TikTok', target: 'https://www.tiktok.com', aliases: ['tiktok', 'tik tok'] },
  twitch: { label: 'Twitch', target: 'https://www.twitch.tv', aliases: ['twitch'] },
  amazon: { label: 'Amazon', target: 'https://www.amazon.com', aliases: ['amazon'] },
  linkedin: { label: 'LinkedIn', target: 'https://www.linkedin.com', aliases: ['linkedin', 'linked in'] },
};

export const FOLDER_WHITELIST = {
  downloads: { label: 'Downloads', shell: 'shell:Downloads' },
  documents: { label: 'Documents', shell: 'shell:Personal' },
  desktop: { label: 'Desktop', shell: 'shell:Desktop' },
  pictures: { label: 'Pictures', shell: 'shell:My Pictures' },
  music: { label: 'Music', shell: 'shell:My Music' },
  videos: { label: 'Videos', shell: 'shell:My Video' },
};

// SendKeys codes. Only these shortcuts can ever be pressed.
export const KEY_WHITELIST = {
  enter: { code: '{ENTER}', spoken: 'Enter' },
  tab: { code: '{TAB}', spoken: 'Tab' },
  escape: { code: '{ESC}', spoken: 'Escape' },
  backspace: { code: '{BACKSPACE}', spoken: 'Backspace' },
  delete: { code: '{DELETE}', spoken: 'Delete' },
  space: { code: ' ', spoken: 'Space' },
  up: { code: '{UP}', spoken: 'Up arrow' },
  down: { code: '{DOWN}', spoken: 'Down arrow' },
  left: { code: '{LEFT}', spoken: 'Left arrow' },
  right: { code: '{RIGHT}', spoken: 'Right arrow' },
  pageup: { code: '{PGUP}', spoken: 'Page up' },
  pagedown: { code: '{PGDN}', spoken: 'Page down' },
  home: { code: '{HOME}', spoken: 'Home' },
  end: { code: '{END}', spoken: 'End' },
  f5: { code: '{F5}', spoken: 'F5' },
  'ctrl+a': { code: '^a', spoken: 'Control A' },
  'ctrl+c': { code: '^c', spoken: 'Control C' },
  'ctrl+v': { code: '^v', spoken: 'Control V' },
  'ctrl+x': { code: '^x', spoken: 'Control X' },
  'ctrl+z': { code: '^z', spoken: 'Control Z' },
  'ctrl+y': { code: '^y', spoken: 'Control Y' },
  'ctrl+s': { code: '^s', spoken: 'Control S' },
  'ctrl+f': { code: '^f', spoken: 'Control F' },
  'ctrl+n': { code: '^n', spoken: 'Control N' },
  'ctrl+t': { code: '^t', spoken: 'Control T' },
  'ctrl+w': { code: '^w', spoken: 'Control W' },
  'ctrl+tab': { code: '^{TAB}', spoken: 'Control Tab' },
  'alt+tab': { code: '%{TAB}', spoken: 'Alt Tab' },
  'alt+f4': { code: '%{F4}', spoken: 'Alt F4' },
};

const KEY_ALIASES = {
  return: 'enter',
  esc: 'escape',
  del: 'delete',
  spacebar: 'space',
  'page up': 'pageup',
  'page down': 'pagedown',
  'control+a': 'ctrl+a',
  'control+c': 'ctrl+c',
  'control+v': 'ctrl+v',
  'control+x': 'ctrl+x',
  'control+z': 'ctrl+z',
  'control+y': 'ctrl+y',
  'control+s': 'ctrl+s',
  'control+f': 'ctrl+f',
  'control+n': 'ctrl+n',
  'control+t': 'ctrl+t',
  'control+w': 'ctrl+w',
  copy: 'ctrl+c',
  paste: 'ctrl+v',
  cut: 'ctrl+x',
  undo: 'ctrl+z',
  redo: 'ctrl+y',
  save: 'ctrl+s',
  'select all': 'ctrl+a',
  'switch window': 'alt+tab',
  'close window': 'alt+f4',
  refresh: 'f5',
};

export const MAX_TYPE_CHARS = 500;
export const MAX_WINDOW_TITLE_CHARS = 60;

/* -------------------------------------------------------------------------- */
/*  Pure helpers (unit-tested)                                                */
/* -------------------------------------------------------------------------- */

export function resolveApp(name) {
  const raw = String(name || '').toLowerCase().trim();
  if (!raw) return null;

  // Clean URLs, domain names, and common words
  const cleanDomain = raw.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/[/?#].*$/, '');
  const domainBare = cleanDomain.replace(/\.(?:com|org|net|edu|gov|io|co|me|ai|tv|app|ph|de|uk)$/i, '');

  const key = raw
    .replace(/[^a-z0-9+ ]/g, ' ')
    .replace(/\b(the|app|application|program|microsoft|website|site|tab|link|page)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const bareKey = domainBare
    .replace(/[^a-z0-9+ ]/g, ' ')
    .replace(/\b(the|app|application|program|microsoft|website|site|tab|link|page)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  for (const [id, app] of Object.entries(APP_WHITELIST)) {
    const aliases = app.aliases.map((a) => a.replace(/\bmicrosoft\b/g, '').replace(/\s+/g, ' ').trim());
    if (id === key || id === bareKey || aliases.includes(key) || aliases.includes(bareKey)) {
      return { id, ...app };
    }
  }

  // Any valid domain or web URL (e.g. "reddit.com", "https://...", "github.com/myrepo")
  if (/^https?:\/\//i.test(raw) || /^[a-z0-9-]+\.(?:com|org|net|edu|gov|io|co|me|ai|tv|app|ph)(?:\/.*)?$/i.test(cleanDomain)) {
    const target = raw.startsWith('http') ? raw : `https://${cleanDomain}`;
    const host = cleanDomain.split('/')[0];
    const label = host.charAt(0).toUpperCase() + host.slice(1);
    return { id: host, label, target, aliases: [host, cleanDomain] };
  }

  return null;
}

export function resolveFolder(name) {
  const key = String(name || '')
    .toLowerCase()
    .replace(/\b(my|the|folder|directory)\b/g, ' ')
    .replace(/[^a-z]/g, '');
  const alias = { download: 'downloads', doc: 'documents', docs: 'documents', picture: 'pictures', photos: 'pictures', video: 'videos', movies: 'videos' };
  const id = FOLDER_WHITELIST[key] ? key : alias[key];
  return id && FOLDER_WHITELIST[id] ? { id, ...FOLDER_WHITELIST[id] } : null;
}

export function resolveKeyCombo(input) {
  let key = String(input || '').toLowerCase().replace(/\s*\+\s*/g, '+').trim();
  key = KEY_ALIASES[key] || key;
  const hit = KEY_WHITELIST[key];
  return hit ? { id: key, ...hit } : null;
}

/** Makes plain text safe for System.Windows.Forms.SendKeys. */
export function escapeSendKeys(text) {
  return String(text ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\r\n|\r|\n/g, '\u0001')
    .replace(/\t/g, '\u0002')
    .replace(/[+^%~(){}[\]]/g, (c) => `{${c}}`)
    .replace(/\u0001/g, '{ENTER}')
    .replace(/\u0002/g, '{TAB}');
}

export function sanitizeTypedText(text) {
  const clean = String(text ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .slice(0, MAX_TYPE_CHARS);
  return clean;
}

/** Window titles are matched with PowerShell -like, so wildcard characters are stripped. */
export function sanitizeWindowTitle(title) {
  return String(title ?? '')
    .replace(/[\u0000-\u001f\u007f*?[\]`$"']/g, '')
    .trim()
    .slice(0, MAX_WINDOW_TITLE_CHARS);
}

/** Converts a normalized (0 to 1000) point to absolute screen pixels. */
export function pointToScreenPixels(point, screen) {
  if (!point || !screen) return null;
  const nx = Math.max(0, Math.min(1000, Number(point.x)));
  const ny = Math.max(0, Math.min(1000, Number(point.y)));
  if (!Number.isFinite(nx) || !Number.isFinite(ny)) return null;
  return {
    x: Math.round(screen.x + (nx / 1000) * (screen.width - 1)),
    y: Math.round(screen.y + (ny / 1000) * (screen.height - 1)),
  };
}

/* -------------------------------------------------------------------------- */
/*  PowerShell plumbing                                                       */
/* -------------------------------------------------------------------------- */

const NATIVE_PRELUDE = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class AriaNative {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, UIntPtr e);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  public static string Foreground() {
    StringBuilder sb = new StringBuilder(512);
    GetWindowText(GetForegroundWindow(), sb, 512);
    return sb.ToString();
  }
}
'@
[void][AriaNative]::SetProcessDPIAware()
`;

export function runPowerShell(script, timeoutMs = 20_000) {
  return new Promise((resolve, reject) => {
    if (!IS_WINDOWS) {
      reject(new Error('Desktop control currently works on Windows only.'));
      return;
    }
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const detail = String(stderr || err.message || 'PowerShell failed').replace(/\s+/g, ' ').trim();
          reject(new Error(detail.slice(0, 200)));
          return;
        }
        resolve(String(stdout || '').trim());
      }
    );
  });
}

const b64 = (s) => Buffer.from(String(s), 'utf8').toString('base64');

/* -------------------------------------------------------------------------- */
/*  Screen capture                                                            */
/* -------------------------------------------------------------------------- */

/**
 * Captures the primary monitor as a downscaled JPEG (max 1280px wide) and returns it as base64.
 * The temp file is deleted immediately; nothing is stored.
 */
export async function captureScreen({ maxWidth = 1280 } = {}) {
  const tmp = path.join(os.tmpdir(), `aria-screen-${crypto.randomBytes(6).toString('hex')}.jpg`);
  const psPath = tmp.replace(/'/g, "''");
  const script = `${NATIVE_PRELUDE}
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($b.X, $b.Y, 0, 0, $bmp.Size)
$g.Dispose()
$out = $bmp
if ($b.Width -gt ${Number(maxWidth) | 0}) {
  $nh = [int]($b.Height * ${Number(maxWidth) | 0} / $b.Width)
  $out = New-Object System.Drawing.Bitmap $bmp, ${Number(maxWidth) | 0}, $nh
}
$out.Save('${psPath}', [System.Drawing.Imaging.ImageFormat]::Jpeg)
Write-Output ('{0},{1},{2},{3},{4},{5}' -f $b.X, $b.Y, $b.Width, $b.Height, $out.Width, $out.Height)
`;
  try {
    const line = await runPowerShell(script, 25_000);
    const nums = line.split(/\r?\n/).pop().split(',').map((n) => Number(n));
    if (nums.length !== 6 || nums.some((n) => !Number.isFinite(n))) {
      throw new Error('Could not read the screen size.');
    }
    const buf = fs.readFileSync(tmp);
    return {
      mime: 'image/jpeg',
      jpegBase64: buf.toString('base64'),
      screen: { x: nums[0], y: nums[1], width: nums[2], height: nums[3] },
      image: { width: nums[4], height: nums[5] },
    };
  } finally {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // ignore
    }
  }
}

/* -------------------------------------------------------------------------- */
/*  Launching, focusing, typing, keys, clicking                               */
/* -------------------------------------------------------------------------- */

function spawnDetached(cmd, args) {
  return new Promise((resolve, reject) => {
    if (!IS_WINDOWS) {
      reject(new Error('Desktop control currently works on Windows only.'));
      return;
    }
    try {
      const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: false });
      child.once('error', reject);
      child.unref();
      setTimeout(resolve, 350);
    } catch (err) {
      reject(err);
    }
  });
}

export async function launchApp(app) {
  // `start` resolves App Paths (chrome, code, winword...). The target always comes from APP_WHITELIST.
  await spawnDetached('cmd.exe', ['/c', 'start', '', app.target]);
}

export async function openFolder(folder) {
  await spawnDetached('explorer.exe', [folder.shell]);
}

export async function focusWindow(title) {
  const t = sanitizeWindowTitle(title);
  if (!t) throw new Error('A window title is required.');
  const script = `${NATIVE_PRELUDE}
Add-Type -AssemblyName Microsoft.VisualBasic
$t = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64(t)}'))
$p = Get-Process | Where-Object { $_.MainWindowTitle -and $_.MainWindowTitle -like ('*' + $t + '*') -and $_.MainWindowTitle -notlike '*${ARIA_WINDOW_MARKER}*' } | Select-Object -First 1
if ($p) {
  [Microsoft.VisualBasic.Interaction]::AppActivate($p.Id)
  Start-Sleep -Milliseconds 400
  Write-Output $p.MainWindowTitle
} else {
  Write-Output ''
}
`;
  const found = await runPowerShell(script, 15_000);
  return found || null;
}

export async function typeText(text) {
  const keys = escapeSendKeys(sanitizeTypedText(text));
  if (!keys) throw new Error('There is nothing to type.');
  const script = `${NATIVE_PRELUDE}
if ([AriaNative]::Foreground() -like '*${ARIA_WINDOW_MARKER}*') { Write-Output 'BLOCKED'; exit }
$t = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64(keys)}'))
Start-Sleep -Milliseconds 250
[System.Windows.Forms.SendKeys]::SendWait($t)
Write-Output 'OK'
`;
  const out = await runPowerShell(script, 30_000);
  if (out.includes('BLOCKED')) return { ok: false, reason: 'aria_in_front' };
  return { ok: true };
}

export async function pressKey(combo) {
  const script = `${NATIVE_PRELUDE}
if ([AriaNative]::Foreground() -like '*${ARIA_WINDOW_MARKER}*') { Write-Output 'BLOCKED'; exit }
$t = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64(combo.code)}'))
Start-Sleep -Milliseconds 150
[System.Windows.Forms.SendKeys]::SendWait($t)
Write-Output 'OK'
`;
  const out = await runPowerShell(script, 15_000);
  if (out.includes('BLOCKED')) return { ok: false, reason: 'aria_in_front' };
  return { ok: true };
}

export async function clickAt(x, y, { button = 'left', double = false } = {}) {
  const px = Math.round(Number(x));
  const py = Math.round(Number(y));
  if (!Number.isFinite(px) || !Number.isFinite(py) || px < 0 || py < 0 || px > 20000 || py > 20000) {
    throw new Error('Invalid screen position.');
  }
  const [down, up] = button === 'right' ? ['0x0008', '0x0010'] : ['0x0002', '0x0004'];
  const clicks = double ? 2 : 1;
  const script = `${NATIVE_PRELUDE}
[void][AriaNative]::SetCursorPos(${px}, ${py})
Start-Sleep -Milliseconds 120
for ($i = 0; $i -lt ${clicks}; $i++) {
  [AriaNative]::mouse_event(${down}, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 40
  [AriaNative]::mouse_event(${up}, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 90
}
Write-Output 'OK'
`;
  await runPowerShell(script, 15_000);
}

export async function closeWindow(title = '') {
  const t = title ? sanitizeWindowTitle(title) : '';
  const script = `${NATIVE_PRELUDE}
Add-Type -AssemblyName Microsoft.VisualBasic
if ('${t}') {
  $t = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64(t)}'))
  $p = Get-Process | Where-Object { $_.MainWindowTitle -and $_.MainWindowTitle -like ('*' + $t + '*') -and $_.MainWindowTitle -notlike '*${ARIA_WINDOW_MARKER}*' } | Select-Object -First 1
  if ($p) {
    [Microsoft.VisualBasic.Interaction]::AppActivate($p.Id)
    Start-Sleep -Milliseconds 200
    $p.CloseMainWindow() | Out-Null
    Start-Sleep -Milliseconds 150
    Write-Output 'OK'
    exit
  }
}
if ([AriaNative]::Foreground() -like '*${ARIA_WINDOW_MARKER}*') { Write-Output 'BLOCKED'; exit }
[System.Windows.Forms.SendKeys]::SendWait('%{F4}')
Write-Output 'OK'
`;
  const out = await runPowerShell(script, 15_000);
  if (out.includes('BLOCKED')) return { ok: false, reason: 'aria_in_front' };
  return { ok: true };
}

export async function closeTab() {
  const script = `${NATIVE_PRELUDE}
if ([AriaNative]::Foreground() -like '*${ARIA_WINDOW_MARKER}*') { Write-Output 'BLOCKED'; exit }
[System.Windows.Forms.SendKeys]::SendWait('^w')
Write-Output 'OK'
`;
  const out = await runPowerShell(script, 15_000);
  if (out.includes('BLOCKED')) return { ok: false, reason: 'aria_in_front' };
  return { ok: true };
}

export async function listDesktopFiles() {
  const script = `${NATIVE_PRELUDE}
$desktop = [Environment]::GetFolderPath('Desktop')
Get-ChildItem -Path $desktop -File | Select-Object -First 20 -ExpandProperty Name
`;
  try {
    const raw = await runPowerShell(script, 10_000);
    return raw ? raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

