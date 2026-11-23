/**
 * Aria — Real-Time Voice AI Frontend Engine (Phase 1)
 *
 * Exports pure, DOM-free `sanitizeForSpeech` and `SentenceChunker` so they can
 * be unit-tested directly with `node --test`, while powering the full-screen
 * dark aurora-ring voice HUD in the browser.
 */

/* -------------------------------------------------------------------------- */
/*  1. Pure Speech Sanitizer (Applied Immediately Before TTS & Subtitles)     */
/* -------------------------------------------------------------------------- */

const ABBREVIATION_MAP = [
  [/\be\.g\.,?/gi, 'for example'],
  [/\bi\.e\.,?/gi, 'that is'],
  [/\betc\./gi, 'et cetera'],
  [/\bvs\./gi, 'versus'],
  [/\bDr\./g, 'Doctor'],
  [/\bMr\./g, 'Mister'],
  [/\bMrs\./g, 'Missus'],
  [/\bMs\./g, 'Ms'],
  [/\bProf\./g, 'Professor'],
  [/\bapprox\./gi, 'approximately'],
  [/\bmin\./gi, 'minutes'],
  [/\bsec\./gi, 'seconds'],
];

export function sanitizeForSpeech(input) {
  if (typeof input !== 'string' || !input) return '';

  let text = input
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\((?:[^)]+)\)/g, '$1')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/(\*\*|__|~~)/g, '')
    .replace(/\*([^*\n]+)\*/g, '$1')
    .replace(/(^|[\s(])_([^_\n]+)_(?=$|[\s.,!?;:)])/g, '$1$2')
    .replace(/\*/g, '')
    .replace(/\$(\d[\d,]*)(?:\.(\d{2}))?\b/g, (_, rawDollars, rawCents) => {
      const dollars = Number(rawDollars.replace(/,/g, ''));
      const dLabel = dollars === 1 ? 'dollar' : 'dollars';
      if (rawCents !== undefined) {
        const cents = Number(rawCents);
        if (cents > 0) {
          const cLabel = cents === 1 ? 'cent' : 'cents';
          return `${dollars} ${dLabel} ${cents} ${cLabel}`;
        }
      }
      return `${dollars} ${dLabel}`;
    })
    .replace(/(-?\d+(?:\.\d+)?)\s*°\s*C\b/gi, '$1 degrees Celsius')
    .replace(/(-?\d+(?:\.\d+)?)\s*°\s*F\b/gi, '$1 degrees Fahrenheit')
    .replace(/(-?\d+(?:\.\d+)?)\s*°/g, '$1 degrees')
    .replace(/(\d+(?:\.\d+)?)\s*km\/h\b/gi, '$1 kilometers per hour')
    .replace(/(\d+(?:\.\d+)?)\s*mph\b/gi, '$1 miles per hour')
    .replace(/(\d+(?:\.\d+)?)\s*%/g, '$1 percent')
    .replace(/\b(\d{1,2}):(\d{2})\s*(AM|PM|a\.m\.|p\.m\.)\b/gi, (_, h, m, meridiem) => {
      const cleanMeridiem = meridiem.replace(/\./g, '').toUpperCase();
      if (m === '00') return `${Number(h)} ${cleanMeridiem}`;
      if (m.startsWith('0')) return `${Number(h)} oh ${Number(m)} ${cleanMeridiem}`;
      return `${Number(h)} ${m} ${cleanMeridiem}`;
    })
    .replace(/\s&\s/g, ' and ');

  for (const [pattern, replacement] of ABBREVIATION_MAP) {
    text = text.replace(pattern, replacement);
  }

  text = text
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\uFE0F\u200D]/gu, '')
    .replace(/[#|^<>\\~[\]{}]/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

  return text;
}

/* -------------------------------------------------------------------------- */
/*  2. Streaming Sentence Chunker                                             */
/* -------------------------------------------------------------------------- */

const ABBREV_END_RE =
  /(?:\b(?:Mr|Mrs|Ms|Dr|Prof|St|Sr|Jr|vs|etc|approx|min|sec|No|Fig|Inc|Ltd|U\.S|U\.K|e\.g|i\.e|a\.m|p\.m))\.$/i;

export class SentenceChunker {
  constructor({ firstChunkMinChars = 20, firstChunkMaxChars = 40 } = {}) {
    this.buffer = '';
    this.emittedCount = 0;
    this.firstChunkMinChars = firstChunkMinChars;
    this.firstChunkMaxChars = firstChunkMaxChars;
  }

  push(delta) {
    if (!delta) return [];
    this.buffer += delta;
    const ready = [];

    while (true) {
      const idx = this._findSplitIndex(this.buffer);
      if (idx === -1) break;
      const chunk = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx).trimStart();
      if (chunk) {
        ready.push(chunk);
        this.emittedCount += 1;
      }
    }

    return ready;
  }

  flush() {
    const tail = this.buffer.trim();
    this.buffer = '';
    if (!tail) return [];
    this.emittedCount += 1;
    return [tail];
  }

  _findSplitIndex(text) {
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      const next = text[i + 1];
      const prev = i > 0 ? text[i - 1] : '';

      if (next === undefined || !/\s/.test(next)) continue;

      if (ch === ',' && this.emittedCount === 0 && i + 1 >= this.firstChunkMinChars) {
        if (!(/\d/.test(prev) && /\d/.test(next))) return i + 1;
      }

      if (!'.!?;:'.includes(ch)) continue;
      if ((ch === '.' || ch === ':') && /\d/.test(prev) && /\d/.test(next)) continue;

      const candidate = text.slice(0, i + 1).trim();
      if (ch === '.' && ABBREV_END_RE.test(candidate)) continue;
      if (ch === '.' && /(?:^|\s)[A-Za-z]\.$/.test(candidate)) continue;

      if (candidate.length >= 2) return i + 1;
    }
    return -1;
  }
}

/* -------------------------------------------------------------------------- */
/*  3. Voice Ranking Engine (Prioritizes Female Voices for Aria Persona)      */
/* -------------------------------------------------------------------------- */

export const FEMALE_VOICE_NAMES = [
  'aria', 'jenny', 'michelle', 'ana', 'sonia', 'clara', 'emma', 'olivia',
  'samantha', 'victoria', 'karen', 'zira', 'susan', 'hazel', 'serena',
  'ava', 'allison', 'fiona', 'tessa', 'veena', 'moira', 'amy', 'joanna',
  'kendra', 'kimberly', 'salli', 'ivy', 'chloe', 'stephanie', 'female'
];

export const MALE_VOICE_NAMES = [
  'male', 'david', 'mark', 'george', 'ryan', 'daniel', 'guy', 'christopher',
  'eric', 'brian', 'richard', 'tom', 'alex', 'fred', 'ralph', 'junior',
  'albert', 'steffan', 'william', 'james', 'john', 'michael', 'arthur'
];

export function isMaleVoice(name) {
  const lower = String(name || '').toLowerCase();
  if (lower.includes('female')) return false;
  return MALE_VOICE_NAMES.some((m) => {
    if (m === 'male') return /\b(male)\b/i.test(lower);
    return lower.includes(m);
  });
}

export function isFemaleVoice(name) {
  const lower = String(name || '').toLowerCase();
  if (isMaleVoice(lower)) return false;
  return FEMALE_VOICE_NAMES.some((f) => lower.includes(f)) || lower.includes('google us english');
}

export function rankBrowserVoices(voices, targetLang = 'en-US') {
  if (!Array.isArray(voices)) return [];
  const targetPrefix = String(targetLang || 'en').split('-')[0].toLowerCase();
  const targetExact = String(targetLang || 'en-us').toLowerCase();

  const score = (v) => {
    const name = String(v.name || '').toLowerCase();
    const lang = String(v.lang || '').toLowerCase();
    let s = 0;

    // 1. Language preference: target language first
    if (lang === targetExact) s += 160;
    else if (lang.startsWith(targetPrefix)) s += 120;
    else if (lang.startsWith('en')) s += 40;

    // 2. High quality natural/neural engine
    if (name.includes('natural') || name.includes('online') || name.includes('neural')) s += 60;

    // 3. Absolute top pick: Microsoft Aria (named after Aria herself!)
    if (name.includes('aria')) s += 140;

    // 4. Female voice priority (Aria is a female AI assistant)
    if (isFemaleVoice(name)) s += 90;

    // 5. Heavy penalty for male voices
    if (isMaleVoice(name)) s -= 180;

    return s;
  };

  return [...voices].sort((a, b) => score(b) - score(a));
}

/* -------------------------------------------------------------------------- */
/*  4. Browser Runtime (Dark Aurora-Ring Voice UI — Phase 1)                  */
/* -------------------------------------------------------------------------- */

const STORAGE_KEY = 'aria_phase1_prefs_v1';
const FILLER_ONLY_RE = /^(?:um+|uh+|ah+|er+|hmm+|mm+|oh+|like|you know)?[\s.,!?]*$/i;
const WAKE_WORD_RE = /^(?:hey\s+|ok\s+|okay\s+|yo\s+)?aria[,:\s-]*/i;

const ACTIVITY_META = {
  memory: { icon: '◈', label: 'Memory' },
  reminder: { icon: '◷', label: 'Reminder' },
  calendar: { icon: '◫', label: 'Calendar' },
  search: { icon: '◎', label: 'Searching' },
  image: { icon: '✦', label: 'Prism Studio' },
  link: { icon: '↗', label: 'Link' },
  weather: { icon: '☁', label: 'Weather' },
  timer: { icon: '⏱', label: 'Timer' },
  tasks: { icon: '✓', label: 'Tasks' },
  clock: { icon: '◷', label: 'Clock' },
  calc: { icon: '∑', label: 'Calc' },
  book: { icon: '▤', label: 'Dictionary' },
};

function initAriaApp() {
  const el = {
    stage: document.getElementById('auroraStage'),
    stateWordmark: document.getElementById('stateWordmark'),
    activityStrip: document.getElementById('activityStrip'),
    auroraTrigger: document.getElementById('auroraTrigger'),
    auroraCanvas: document.getElementById('auroraCanvas'),
    ariaCaption: document.getElementById('ariaCaption'),
    noticePill: document.getElementById('noticePill'),
    micBtn: document.getElementById('micBtn'),
    interruptBtn: document.getElementById('interruptBtn'),

    // Floating Confirmation, Sources & Timer Cards
    confirmCard: document.getElementById('confirmCard'),
    confirmKicker: document.getElementById('confirmKicker'),
    confirmSummary: document.getElementById('confirmSummary'),
    confirmYesBtn: document.getElementById('confirmYesBtn'),
    confirmNoBtn: document.getElementById('confirmNoBtn'),
    linksCard: document.getElementById('linksCard'),
    linksList: document.getElementById('linksList'),
    linksCloseBtn: document.getElementById('linksCloseBtn'),
    timerCard: document.getElementById('timerCard'),
    timersList: document.getElementById('timersList'),

    // Unique Prism Image UI
    prismCard: document.getElementById('prismImageCard'),
    prismMetaBadge: document.getElementById('prismMetaBadge'),
    prismCloseBtn: document.getElementById('prismCloseBtn'),
    prismShimmer: document.getElementById('prismShimmer'),
    prismStatusText: document.getElementById('prismStatusText'),
    prismImg: document.getElementById('prismImg'),
    prismStyles: document.getElementById('prismStyles'),
    prismSaveBtn: document.getElementById('prismSaveBtn'),
    prismFullBtn: document.getElementById('prismFullBtn'),
    prismRegenBtn: document.getElementById('prismRegenBtn'),
    prismDismissBtn: document.getElementById('prismDismissBtn'),
    imageLightbox: document.getElementById('imageLightbox'),
    lightboxImg: document.getElementById('lightboxImg'),
    lightboxDownloadBtn: document.getElementById('lightboxDownloadBtn'),
    lightboxCloseBtn: document.getElementById('lightboxCloseBtn'),

    // Settings, Memory & Data Drawer
    settingsDrawer: document.getElementById('settingsDrawer'),
    settingsOpenBtn: document.getElementById('settingsOpenBtn'),
    memoryOpenBtn: document.getElementById('memoryOpenBtn'),
    settingsCloseBtn: document.getElementById('settingsCloseBtn'),
    tabBtns: [...document.querySelectorAll('.tab-btn')],
    tabPanes: [...document.querySelectorAll('.tab-pane')],

    featMemory: document.getElementById('featMemory'),
    featReminders: document.getElementById('featReminders'),
    featSearch: document.getElementById('featSearch'),
    featImages: document.getElementById('featImages'),
    featUtilities: document.getElementById('featUtilities'),
    featScreen: document.getElementById('featScreen'),
    featDesktop: document.getElementById('featDesktop'),
    proactiveToggle: document.getElementById('proactiveToggle'),
    dndToggle: document.getElementById('dndToggle'),
    wakeModeToggle: document.getElementById('wakeModeToggle'),
    bargeInToggle: document.getElementById('bargeInToggle'),
    speedSlider: document.getElementById('speedSlider'),
    speedVal: document.getElementById('speedVal'),
    silenceSlider: document.getElementById('silenceSlider'),
    silenceVal: document.getElementById('silenceVal'),
    voiceSelect: document.getElementById('voiceSelect'),
    providerSelect: document.getElementById('providerSelect'),
    ttsStatusHint: document.getElementById('ttsStatusHint'),
    testVoiceBtn: document.getElementById('testVoiceBtn'),
    muteBtn: document.getElementById('muteBtn'),
    langSelect: document.getElementById('langSelect'),
    accessCodeInput: document.getElementById('accessCodeInput'),
    refreshUsageBtn: document.getElementById('refreshUsageBtn'),
    metricTokens: document.getElementById('metricTokens'),
    metricTts: document.getElementById('metricTts'),
    metricImages: document.getElementById('metricImages'),

    // Memory Panel
    profileForm: document.getElementById('profileForm'),
    profName: document.getElementById('profName'),
    profTitle: document.getElementById('profTitle'),
    profCity: document.getElementById('profCity'),
    profTimezone: document.getElementById('profTimezone'),
    addMemoryForm: document.getElementById('addMemoryForm'),
    newMemKind: document.getElementById('newMemKind'),
    newMemPerson: document.getElementById('newMemPerson'),
    newMemText: document.getElementById('newMemText'),
    memoryList: document.getElementById('memoryList'),

    // Privacy Panel
    viewMyDataBtn: document.getElementById('viewMyDataBtn'),
    deleteRemindersBtn: document.getElementById('deleteRemindersBtn'),
    deleteMemoryBtn: document.getElementById('deleteMemoryBtn'),
    forgetEverythingBtn: document.getElementById('forgetEverythingBtn'),
    dataViewer: document.getElementById('dataViewer'),
    privacyConfirmModal: document.getElementById('privacyConfirmModal'),
    privacyModalTitle: document.getElementById('privacyModalTitle'),
    privacyModalText: document.getElementById('privacyModalText'),
    privacyConfirmYes: document.getElementById('privacyConfirmYes'),
    privacyConfirmNo: document.getElementById('privacyConfirmNo'),
  };

  const sessionId =
    sessionStorage.getItem('aria_session_id') ||
    (() => {
      const id = `sess-${Math.random().toString(36).slice(2, 10)}`;
      sessionStorage.setItem('aria_session_id', id);
      return id;
    })();

  const savedPrefs = (() => {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    } catch {
      return {};
    }
  })();

  const state = {
    uiState: 'STANDBY', // STANDBY | LISTENING | PROCESSING | SPEAKING
    serverConfig: null,
    provider: savedPrefs.provider && savedPrefs.provider !== 'demo' ? savedPrefs.provider : 'auto',
    speakingSpeed: Math.max(0.9, Math.min(1.6, Number(savedPrefs.speakingSpeed) || 1.0)),
    silenceMs: Math.max(300, Math.min(900, Number(savedPrefs.silenceMs) || 500)),
    wakeMode: Boolean(savedPrefs.wakeMode),
    bargeInEnabled: savedPrefs.bargeInEnabled !== false,
    proactiveSpeech: savedPrefs.proactiveSpeech !== false,
    doNotDisturb: Boolean(savedPrefs.doNotDisturb),
    muted: false,
    browserVoiceUri: savedPrefs.browserVoiceUri || '',
    browserVoices: [],

    language: localStorage.getItem('aria_language') || 'en-US',
    accessCode: localStorage.getItem('aria_access_code') || '',
    mouthOpen: 0,

    // Audio & Visuals
    audioCtx: null,
    micStream: null,
    micAnalyser: null,
    outputAnalyser: null,
    micAmp: 0,
    outputAmp: 0,
    noiseFloor: 0.015,
    bargeInStartMs: 0,

    // Speech Recognition (user speech NEVER rendered on screen!)
    recognition: null,
    listeningEnabled: false,
    userCurrentlyTalking: false,
    finalBuffer: '',
    interimBuffer: '',
    silenceTimer: null,

    // Active Turn & TTS Queue
    activeAbort: null,
    ttsGen: 0,
    ttsQueue: [],
    ttsPlaying: false,
    currentSpokenSentence: '',
    currentAudioEl: null,
    currentAudioUrl: null,
    captionFadeTimer: null,

    // Proactive Event Queue (never interrupts user talking; queues while Aria speaks)
    proactiveQueue: [],

    // Confirmation & Prism Image state
    pendingConfirmation: null,
    currentImage: null,
    timers: [],
    announcedTimerIds: new Set(),
    pendingPrivacyScope: null,
  };

  function persistLocalPrefs() {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          provider: state.provider,
          speakingSpeed: state.speakingSpeed,
          silenceMs: state.silenceMs,
          wakeMode: state.wakeMode,
          bargeInEnabled: state.bargeInEnabled,
          proactiveSpeech: state.proactiveSpeech,
          doNotDisturb: state.doNotDisturb,
          browserVoiceUri: state.browserVoiceUri,
        })
      );
    } catch {
      // ignore storage quota errors
    }
  }

  function escapeHtml(s) {
    return String(s ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;');
  }

  function setHudState(next) {
    state.uiState = next;
    el.stage.dataset.state = next;
    el.stateWordmark.textContent = next;
    el.micBtn.classList.toggle('active', state.listeningEnabled);
  }

  function showNotice(msg, autoClearMs = 4000) {
    if (!msg) {
      el.noticePill.classList.add('hidden');
      el.noticePill.textContent = '';
      return;
    }
    el.noticePill.textContent = msg;
    el.noticePill.classList.remove('hidden');
    if (autoClearMs > 0) {
      setTimeout(() => {
        if (el.noticePill.textContent === msg) {
          el.noticePill.classList.add('hidden');
        }
      }, autoClearMs);
    }
  }

  /* ------------------------------------------------------------------------ */
  /*  Aria-Only Subtitles (Strictly ONLY Aria's spoken words while speaking)  */
  /* ------------------------------------------------------------------------ */

  function showAriaCaption(text) {
    clearTimeout(state.captionFadeTimer);
    if (!text) {
      el.ariaCaption.classList.remove('visible');
      return;
    }
    el.ariaCaption.textContent = text;
    el.ariaCaption.classList.add('visible');
  }

  function clearAriaCaptionSoon(delayMs = 1100) {
    clearTimeout(state.captionFadeTimer);
    state.captionFadeTimer = setTimeout(() => {
      if (!state.ttsPlaying) {
        el.ariaCaption.classList.remove('visible');
      }
    }, delayMs);
  }

  /* ------------------------------------------------------------------------ */
  /*  Small Tool & Memory Activity Icons                                      */
  /* ------------------------------------------------------------------------ */

  function flashActivityIcon(iconKey, customLabel = null, durationMs = 3400) {
    const meta = ACTIVITY_META[iconKey] || { icon: '✦', label: iconKey };
    const chip = document.createElement('span');
    chip.className = 'activity-chip';
    chip.innerHTML = `<span>${meta.icon}</span><span>${escapeHtml(customLabel || meta.label)}</span>`;
    el.activityStrip.appendChild(chip);

    // Keep strip clean (max 3 chips)
    while (el.activityStrip.children.length > 3) {
      el.activityStrip.firstElementChild.remove();
    }

    setTimeout(() => {
      chip.style.opacity = '0';
      chip.style.transition = 'opacity 0.35s ease';
      setTimeout(() => chip.remove(), 360);
    }, durationMs);
  }

  /* ------------------------------------------------------------------------ */
  /*  Glowing Violet Face Renderer with Talking Mouth (Matches Screenshot)    */
  /* ------------------------------------------------------------------------ */

  const ctx = el.auroraCanvas.getContext('2d');
  let phase = 0;
  let nextBlinkTime = Date.now() + 3000 + Math.random() * 3000;
  let blinkStartTime = 0;

  function drawAriaFace() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = el.auroraCanvas.getBoundingClientRect();
    const targetW = Math.max(300, Math.round(rect.width * dpr));
    const targetH = Math.max(300, Math.round(rect.height * dpr));
    if (el.auroraCanvas.width !== targetW || el.auroraCanvas.height !== targetH) {
      el.auroraCanvas.width = targetW;
      el.auroraCanvas.height = targetH;
    }

    const w = el.auroraCanvas.width;
    const h = el.auroraCanvas.height;
    const cx = w / 2;
    const cy = h / 2;
    const baseR = Math.min(w, h) * 0.38;

    ctx.clearRect(0, 0, w, h);

    // Sample live microphone audio amplitude
    if (state.micAnalyser && state.listeningEnabled) {
      const buf = new Uint8Array(state.micAnalyser.fftSize);
      state.micAnalyser.getByteTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i += 1) {
        const v = (buf[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / buf.length);
      state.micAmp = state.micAmp * 0.65 + rms * 0.35;

      // Adaptive acoustic barge-in during SPEAKING
      if (state.uiState !== 'SPEAKING') {
        state.noiseFloor = state.noiseFloor * 0.96 + rms * 0.04;
      } else if (state.bargeInEnabled) {
        const threshold = Math.max(0.085, state.noiseFloor * 3.4);
        if (rms > threshold) {
          if (!state.bargeInStartMs) state.bargeInStartMs = performance.now();
          else if (performance.now() - state.bargeInStartMs > 180) {
            state.bargeInStartMs = 0;
            triggerBargeIn('vad');
          }
        } else {
          state.bargeInStartMs = 0;
        }
      }
    } else {
      state.micAmp *= 0.88;
    }

    // Sample live speaker audio amplitude
    if (state.uiState === 'SPEAKING') {
      if (state.outputAnalyser) {
        const buf = new Uint8Array(state.outputAnalyser.fftSize);
        state.outputAnalyser.getByteTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i += 1) {
          const v = (buf[i] - 128) / 128;
          sum += v * v;
        }
        state.outputAmp = state.outputAmp * 0.55 + Math.sqrt(sum / buf.length) * 0.45;
      } else {
        // Natural speech cadence simulation during browser voice or streaming speech
        state.outputAmp = 0.18 + Math.abs(Math.sin(phase * 4.2)) * 0.16 + Math.abs(Math.cos(phase * 2.8)) * 0.1;
      }
    } else {
      state.outputAmp *= 0.82;
    }

    const speedMult =
      state.uiState === 'PROCESSING'
        ? 2.0
        : state.uiState === 'SPEAKING'
          ? 1.6
          : state.uiState === 'LISTENING'
            ? 1.2
            : 0.7;
    phase += 0.016 * speedMult;

    // --- Ambient Center Purple Glow ---
    const glowRadius = baseR * 1.5;
    const radialGlow = ctx.createRadialGradient(cx, cy - baseR * 0.1, baseR * 0.1, cx, cy - baseR * 0.1, glowRadius);
    const glowAlpha =
      state.uiState === 'SPEAKING'
        ? 0.22 + state.outputAmp * 0.35
        : state.uiState === 'LISTENING'
          ? 0.16 + Math.min(0.25, state.micAmp * 2.5)
          : state.uiState === 'PROCESSING'
            ? 0.18 + Math.sin(phase * 2) * 0.08
            : 0.12;

    radialGlow.addColorStop(0, `rgba(139, 92, 246, ${glowAlpha})`);
    radialGlow.addColorStop(0.55, `rgba(124, 58, 237, ${glowAlpha * 0.4})`);
    radialGlow.addColorStop(1, 'rgba(5, 4, 10, 0)');
    ctx.fillStyle = radialGlow;
    ctx.beginPath();
    ctx.arc(cx, cy - baseR * 0.1, glowRadius, 0, Math.PI * 2);
    ctx.fill();

    // --- Blinking Logic ---
    const now = Date.now();
    let blinkScaleY = 1.0;
    if (now >= nextBlinkTime && blinkStartTime === 0) {
      blinkStartTime = now;
    }
    if (blinkStartTime > 0) {
      const elapsed = now - blinkStartTime;
      const blinkDuration = 140;
      if (elapsed < blinkDuration) {
        blinkScaleY = Math.max(0.06, 1.0 - Math.sin((elapsed / blinkDuration) * Math.PI));
      } else {
        blinkStartTime = 0;
        nextBlinkTime = now + 3500 + Math.random() * 4500;
      }
    }

    // Breathing / gentle pulse
    const breathe = Math.sin(phase * 1.5) * (baseR * 0.015);
    const eyeSpacing = baseR * 0.44;
    const eyeCenterY = cy - baseR * 0.22 + breathe;
    const eyeRadiusX = baseR * 0.21;
    const eyeRadiusY = Math.max(baseR * 0.03, (baseR * 0.50 + breathe) * blinkScaleY);

    // --- Draw the Two Glowing Purple Vertical Oval Eyes ---
    const drawEye = (eyeX) => {
      ctx.save();

      // Outer Bloom / Soft Purple Aura
      ctx.shadowColor = state.uiState === 'PROCESSING' ? '#38bdf8' : '#8b5cf6';
      ctx.shadowBlur = (26 + (state.uiState === 'SPEAKING' ? state.outputAmp * 30 : 0)) * dpr;

      // Vertical oval gradient matching the screenshot
      const eyeGrad = ctx.createLinearGradient(eyeX, eyeCenterY - eyeRadiusY, eyeX, eyeCenterY + eyeRadiusY);
      if (state.uiState === 'PROCESSING') {
        eyeGrad.addColorStop(0, '#7dd3fc');
        eyeGrad.addColorStop(0.5, '#38bdf8');
        eyeGrad.addColorStop(1, '#0284c7');
      } else {
        eyeGrad.addColorStop(0, '#a855f7');
        eyeGrad.addColorStop(0.4, '#8b5cf6');
        eyeGrad.addColorStop(1, '#7c3aed');
      }

      ctx.fillStyle = eyeGrad;
      ctx.beginPath();
      ctx.ellipse(eyeX, eyeCenterY, eyeRadiusX, eyeRadiusY, 0, 0, Math.PI * 2);
      ctx.fill();

      // Inner luminous center core for vivid radiance
      if (blinkScaleY > 0.3) {
        const coreGrad = ctx.createRadialGradient(eyeX, eyeCenterY, 2 * dpr, eyeX, eyeCenterY, eyeRadiusX * 0.85);
        coreGrad.addColorStop(0, 'rgba(238, 242, 255, 0.45)');
        coreGrad.addColorStop(0.6, 'rgba(192, 132, 252, 0.25)');
        coreGrad.addColorStop(1, 'rgba(124, 58, 237, 0)');
        ctx.fillStyle = coreGrad;
        ctx.beginPath();
        ctx.ellipse(eyeX, eyeCenterY, eyeRadiusX * 0.85, eyeRadiusY * 0.85, 0, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();
    };

    drawEye(cx - eyeSpacing);
    drawEye(cx + eyeSpacing);

    // --- Draw the Smiling / Talking Mouth ---
    // Smooth mouth opening tracking outputAmp & syllable cadence
    let targetMouthOpen = 0;
    if (state.uiState === 'SPEAKING') {
      const syllableWave = Math.abs(Math.sin(phase * 8.0)) * 0.55 + Math.abs(Math.cos(phase * 4.4)) * 0.45;
      targetMouthOpen = Math.min(1.0, Math.max(0.12, state.outputAmp * 2.6 + syllableWave * 0.38));
    }
    state.mouthOpen = (state.mouthOpen || 0) * 0.52 + targetMouthOpen * 0.48;

    const mouthCenterY = cy + baseR * 0.42;
    const mouthWidth = baseR * 0.62;
    const leftCornerX = cx - mouthWidth / 2;
    const rightCornerX = cx + mouthWidth / 2;
    const baseSmileCurve = baseR * 0.16;

    ctx.save();
    ctx.shadowColor = state.uiState === 'PROCESSING' ? '#38bdf8' : '#8b5cf6';
    ctx.shadowBlur = 18 * dpr;

    if (state.mouthOpen <= 0.08) {
      // Resting / Gentle Smile Line (matching screenshot)
      ctx.beginPath();
      ctx.moveTo(leftCornerX, mouthCenterY);
      ctx.quadraticCurveTo(cx, mouthCenterY + baseSmileCurve, rightCornerX, mouthCenterY);
      ctx.strokeStyle = '#8b5cf6';
      ctx.lineWidth = 3.6 * dpr;
      ctx.lineCap = 'round';
      ctx.stroke();
    } else {
      // Dynamic Talking Mouth (mouth smoothly opens and closes as Aria speaks)
      const openDepth = baseR * 0.36 * state.mouthOpen;
      const topDip = baseR * 0.06 * (1 - state.mouthOpen);

      ctx.beginPath();
      // Upper lip curve
      ctx.moveTo(leftCornerX, mouthCenterY);
      ctx.quadraticCurveTo(cx, mouthCenterY + topDip, rightCornerX, mouthCenterY);
      // Lower lip curve (opens downwards into expressive smile cavity)
      ctx.quadraticCurveTo(cx, mouthCenterY + baseSmileCurve + openDepth, leftCornerX, mouthCenterY);
      ctx.closePath();

      // Deep dark plum/violet interior mouth cavity
      ctx.fillStyle = 'rgba(16, 9, 30, 0.94)';
      ctx.fill();

      // Glowing violet lip contour
      ctx.strokeStyle = state.uiState === 'PROCESSING' ? '#38bdf8' : '#a855f7';
      ctx.lineWidth = 3.6 * dpr;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke();
    }

    ctx.restore();

    requestAnimationFrame(drawAriaFace);
  }

  /* ------------------------------------------------------------------------ */
  /*  Audio Pipeline, Voice Picker & Ordered TTS Queue                        */
  /* ------------------------------------------------------------------------ */

  async function ensureAudioPipeline() {
    if (!state.audioCtx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      state.audioCtx = new AudioCtx();
    }
    if (state.audioCtx.state === 'suspended') await state.audioCtx.resume();

    if (!state.micStream) {
      state.micStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      const src = state.audioCtx.createMediaStreamSource(state.micStream);
      const analyser = state.audioCtx.createAnalyser();
      analyser.fftSize = 512;
      src.connect(analyser);
      state.micAnalyser = analyser;
    }
  }

  function loadBrowserVoices() {
    if (!('speechSynthesis' in window)) return;
    const raw = window.speechSynthesis.getVoices();
    if (!raw.length) return;
    state.browserVoices = rankBrowserVoices(raw, state.language);
    el.voiceSelect.innerHTML = '';
    for (const v of state.browserVoices.slice(0, 35)) {
      const opt = document.createElement('option');
      opt.value = v.voiceURI;
      opt.textContent = `${v.name} (${v.lang})`;
      el.voiceSelect.appendChild(opt);
    }

    const currentVoice = state.browserVoices.find((v) => v.voiceURI === state.browserVoiceUri);
    const isSavedMale = currentVoice && isMaleVoice(currentVoice.name);

    if (state.browserVoiceUri && currentVoice && !isSavedMale) {
      el.voiceSelect.value = state.browserVoiceUri;
    } else if (state.browserVoices[0]) {
      state.browserVoiceUri = state.browserVoices[0].voiceURI;
      el.voiceSelect.value = state.browserVoiceUri;
      persistLocalPrefs();
    }
  }

  function cancelAllAudio() {
    state.ttsGen += 1;
    state.ttsQueue = [];
    state.ttsPlaying = false;
    state.currentSpokenSentence = '';
    state.outputAmp = 0;
    showAriaCaption('');

    if (state.currentAudioEl) {
      try {
        state.currentAudioEl.pause();
        state.currentAudioEl.src = '';
      } catch {
        // ignore
      }
      state.currentAudioEl = null;
    }
    if (state.currentAudioUrl) {
      URL.revokeObjectURL(state.currentAudioUrl);
      state.currentAudioUrl = null;
    }
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  }

  function triggerBargeIn() {
    cancelAllAudio();
    if (state.activeAbort) {
      state.activeAbort.abort();
      state.activeAbort = null;
    }
    setHudState(state.listeningEnabled ? 'LISTENING' : 'STANDBY');
  }

  function enqueueSentenceForTTS(rawSentence) {
    const clean = sanitizeForSpeech(rawSentence);
    if (!clean) return;

    const gen = state.ttsGen;
    const mode = state.serverConfig?.defaultTts || 'browser';
    const item = { text: clean, gen, audioPromise: null };

    if (!state.muted && (mode === 'elevenlabs' || mode === 'openai')) {
      const endpoint = mode === 'elevenlabs' ? '/api/tts/elevenlabs' : '/api/tts/openai';
      item.audioPromise = fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: clean, speed: state.speakingSpeed }),
      }).then(async (res) => {
        if (!res.ok) throw new Error(`TTS HTTP ${res.status}`);
        return res.blob();
      });
    }

    state.ttsQueue.push(item);
    if (!state.ttsPlaying) drainTtsQueue(gen);
  }

  async function drainTtsQueue(gen) {
    state.ttsPlaying = true;
    while (state.ttsQueue.length > 0 && gen === state.ttsGen) {
      const item = state.ttsQueue.shift();
      if (!item || item.gen !== state.ttsGen) break;

      state.currentSpokenSentence = item.text;
      setHudState('SPEAKING');
      showAriaCaption(item.text);

      if (state.muted) {
        await new Promise((r) => setTimeout(r, Math.max(1200, item.text.length * 42)));
      } else if (item.audioPromise) {
        try {
          const blob = await item.audioPromise;
          if (gen !== state.ttsGen) break;
          await playCloudAudioBlob(blob, gen);
        } catch {
          if (gen === state.ttsGen) await speakBrowserUtterance(item.text, gen);
        }
      } else {
        await speakBrowserUtterance(item.text, gen);
      }
    }

    if (gen === state.ttsGen) {
      state.ttsPlaying = false;
      state.currentSpokenSentence = '';
      clearAriaCaptionSoon(900);
      if (!state.activeAbort) {
        setHudState(state.listeningEnabled ? 'LISTENING' : 'STANDBY');
      }
      flushProactiveQueue();
    }
  }

  function playCloudAudioBlob(blob, gen) {
    return new Promise((resolve) => {
      if (gen !== state.ttsGen) return resolve();
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      audio.playbackRate = state.speakingSpeed;
      state.currentAudioEl = audio;
      state.currentAudioUrl = url;

      try {
        if (state.audioCtx) {
          const src = state.audioCtx.createMediaElementSource(audio);
          const analyser = state.audioCtx.createAnalyser();
          analyser.fftSize = 256;
          src.connect(analyser);
          analyser.connect(state.audioCtx.destination);
          state.outputAnalyser = analyser;
        }
      } catch {
        // fallback to synthetic wave
      }

      const done = () => {
        URL.revokeObjectURL(url);
        if (state.currentAudioEl === audio) state.currentAudioEl = null;
        if (state.currentAudioUrl === url) state.currentAudioUrl = null;
        state.outputAnalyser = null;
        resolve();
      };
      audio.onended = done;
      audio.onerror = done;
      audio.play().catch(done);
    });
  }

  function findBestVoiceForText(text) {
    if (!('speechSynthesis' in window)) return null;
    const all = window.speechSynthesis.getVoices() || [];
    let target = null;
    if (/[\u3040-\u30ff]/.test(text)) target = 'ja';
    else if (/[\u4e00-\u9fa5]/.test(text)) target = 'zh';
    else if (/[\uac00-\ud7af]/.test(text)) target = 'ko';
    else if (/[\u0400-\u04ff]/.test(text)) target = 'ru';
    else if (/[\u0600-\u06ff]/.test(text)) target = 'ar';
    else if (/\b(kumusta|salamat|opo|hindi|magandang|ngayon|bakit|saan|kailan|paano)\b/i.test(text)) target = 'fil';
    else if (/\b(hola|gracias|buenos|buenas|por favor|estás|cómo|amigo|dónde)\b/i.test(text)) target = 'es';
    else if (/\b(bonjour|merci|s'il vous plaît|comment|oui|pourquoi)\b/i.test(text)) target = 'fr';
    else if (/\b(hallo|guten|danke|bitte|wie|warum|nicht)\b/i.test(text)) target = 'de';

    if (target) {
      const match = all.find((v) => v.lang && v.lang.toLowerCase().startsWith(target) && !isMaleVoice(v.name)) ||
                    all.find((v) => v.lang && v.lang.toLowerCase().startsWith(target));
      if (match) return match;
    }
    return (
      state.browserVoices.find((v) => v.voiceURI === state.browserVoiceUri) ||
      state.browserVoices[0] ||
      all[0] ||
      null
    );
  }

  function speakBrowserUtterance(text, gen) {
    return new Promise((resolve) => {
      if (!('speechSynthesis' in window) || gen !== state.ttsGen) return resolve();
      const utter = new SpeechSynthesisUtterance(text);
      const chosen = findBestVoiceForText(text);
      if (chosen) {
        utter.voice = chosen;
        if (chosen.lang) utter.lang = chosen.lang;
      }
      utter.rate = state.speakingSpeed;
      utter.pitch = 1.0;
      utter.onend = () => resolve();
      utter.onerror = () => resolve();
      window.speechSynthesis.speak(utter);
    });
  }

  /* ------------------------------------------------------------------------ */
  /*  Echo Filter & Continuous Speech Recognition (Zero User Text Rendered)   */
  /* ------------------------------------------------------------------------ */

  function isLikelyEchoOfAria(heard) {
    if (!state.currentSpokenSentence) return false;
    const hWords = heard.toLowerCase().replace(/[^a-z0-9\s]/g, '').split(/\s+/).filter((w) => w.length > 2);
    if (hWords.length === 0) return false;
    const sSet = new Set(
      state.currentSpokenSentence.toLowerCase().replace(/[^a-z0-9\s]/g, '').split(/\s+/).filter((w) => w.length > 2)
    );
    let overlap = 0;
    for (const w of hWords) {
      if (sSet.has(w)) overlap += 1;
    }
    return overlap / hWords.length >= 0.55;
  }

  async function engageMic() {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      showNotice('Voice recognition requires Google Chrome or Microsoft Edge.', 6000);
      return;
    }
    try {
      await ensureAudioPipeline();
    } catch (err) {
      showNotice(`Microphone permission required (${err.name}).`, 6000);
      return;
    }
    state.listeningEnabled = true;
    startRecognitionLoop();
    if (state.uiState === 'STANDBY') setHudState('LISTENING');
  }

  function disengageMic() {
    state.listeningEnabled = false;
    state.userCurrentlyTalking = false;
    clearTimeout(state.silenceTimer);
    if (state.recognition) {
      try {
        state.recognition.onend = null;
        state.recognition.abort();
      } catch {
        // ignore
      }
      state.recognition = null;
    }
    setHudState('STANDBY');
  }

  function startRecognitionLoop() {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition || !state.listeningEnabled) return;

    if (state.recognition) {
      try {
        state.recognition.onend = null;
        state.recognition.abort();
      } catch {
        // ignore
      }
    }

    const rec = new SpeechRecognition();
    rec.lang = navigator.language || 'en-US';
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    state.finalBuffer = '';
    state.interimBuffer = '';
    state.recognition = rec;

    const dispatchTurn = () => {
      clearTimeout(state.silenceTimer);
      state.userCurrentlyTalking = false;
      const raw = `${state.finalBuffer} ${state.interimBuffer}`.trim();
      state.finalBuffer = '';
      state.interimBuffer = '';

      if (!raw || FILLER_ONLY_RE.test(raw)) {
        flushProactiveQueue();
        return;
      }
      if (state.uiState === 'SPEAKING' && isLikelyEchoOfAria(raw)) return;

      let command = raw;
      if (state.wakeMode) {
        if (!WAKE_WORD_RE.test(raw)) return;
        command = raw.replace(WAKE_WORD_RE, '').trim() || 'Hey Aria';
      }

      if (state.uiState === 'SPEAKING' || state.uiState === 'PROCESSING') {
        triggerBargeIn();
      }
      sendUserTurn(command);
    };

    rec.onresult = (event) => {
      let finals = '';
      let interims = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const r = event.results[i];
        if (r.isFinal) finals += `${r[0].transcript} `;
        else interims += r[0].transcript;
      }

      const preview = `${state.finalBuffer} ${finals} ${interims}`.trim();
      if (!preview) return;

      if (state.uiState === 'SPEAKING') {
        if (!state.bargeInEnabled || isLikelyEchoOfAria(preview)) return;
        if (preview.length >= 3 && !FILLER_ONLY_RE.test(preview)) {
          triggerBargeIn();
        }
      }

      state.userCurrentlyTalking = true;
      if (finals) state.finalBuffer = `${state.finalBuffer} ${finals}`.trim();
      state.interimBuffer = interims.trim();

      clearTimeout(state.silenceTimer);
      state.silenceTimer = setTimeout(dispatchTurn, state.silenceMs);
    };

    rec.onerror = (event) => {
      if (event.error === 'no-speech' || event.error === 'aborted') return;
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        state.listeningEnabled = false;
        setHudState('STANDBY');
        showNotice('Microphone blocked. Allow mic permission in your browser bar.', 6000);
      }
    };

    rec.onend = () => {
      if (state.listeningEnabled) {
        setTimeout(() => {
          if (state.listeningEnabled) startRecognitionLoop();
        }, 120);
      }
    };

    try {
      rec.start();
    } catch {
      // ignore start race
    }
  }

  /* ------------------------------------------------------------------------ */
  /*  SSE Chat Streaming + Tool Handlers + Confirmation Cards                 */
  /* ------------------------------------------------------------------------ */

  async function sendUserTurn(userText) {
    const trimmed = userText.trim();
    if (!trimmed) return;

    if (state.activeAbort) state.activeAbort.abort();
    cancelAllAudio();
    setHudState('PROCESSING');

    const ctrl = new AbortController();
    state.activeAbort = ctrl;
    const chunker = new SentenceChunker({ firstChunkMinChars: 20, firstChunkMaxChars: 40 });

    try {
      const headers = { 'Content-Type': 'application/json' };
      if (state.accessCode) headers['X-Access-Code'] = state.accessCode;

      const res = await fetch('/api/chat', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionId,
          message: trimmed,
          provider: state.provider,
          language: state.language || 'en-US',
        }),
        signal: ctrl.signal,
      });

      if (!res.ok || !res.body) throw new Error(`Server returned HTTP ${res.status}`);

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const frames = buf.split('\n\n');
        buf = frames.pop() || '';

        for (const frame of frames) {
          if (!frame.trim()) continue;
          let eventName = 'message';
          let dataRaw = '';
          for (const line of frame.split('\n')) {
            if (line.startsWith('event:')) eventName = line.slice(6).trim();
            else if (line.startsWith('data:')) dataRaw += line.slice(5).trim();
          }
          if (!dataRaw) continue;
          let payload;
          try {
            payload = JSON.parse(dataRaw);
          } catch {
            continue;
          }

          if (eventName === 'budget_exceeded') {
            showNotice(payload.message || 'Daily limit reached. Basic mode active.', 6000);
          } else if (eventName === 'memory_used') {
            flashActivityIcon('memory', 'Memory', 2800);
          } else if (eventName === 'tool_start') {
            flashActivityIcon(payload.icon || 'tool');
            if (payload.name === 'generate_image') {
              showPrismLoading(payload.args?.prompt, payload.args?.style, payload.args?.size);
            }
          } else if (eventName === 'tool_filler' && payload.text) {
            enqueueSentenceForTTS(payload.text);
          } else if (eventName === 'confirmation_required') {
            showConfirmationCard(payload);
          } else if (eventName === 'confirmation_resolved') {
            hideConfirmationCard();
          } else if (eventName === 'tool_result') {
            handleToolResult(payload);
          } else if (eventName === 'token') {
            for (const chunk of chunker.push(payload.text)) {
              enqueueSentenceForTTS(chunk);
            }
          } else if (eventName === 'error') {
            showNotice(payload.message || 'Sorry, something went wrong.', 8000);
            enqueueSentenceForTTS(payload.spoken || 'Sorry, I ran into a snag on that one.');
          }
        }
      }

      for (const tail of chunker.flush()) {
        enqueueSentenceForTTS(tail);
      }
    } catch (err) {
      if (err.name !== 'AbortError') {
        showNotice(err.message || 'Connection interrupted.', 4500);
      }
    } finally {
      if (state.activeAbort === ctrl) state.activeAbort = null;
      if (!state.ttsPlaying && state.ttsQueue.length === 0) {
        setHudState(state.listeningEnabled ? 'LISTENING' : 'STANDBY');
        flushProactiveQueue();
      }
    }
  }

  /* ------------------------------------------------------------------------ */
  /*  Confirmation Card, Verified Source Links & Timers                       */
  /* ------------------------------------------------------------------------ */

  function showConfirmationCard(pending) {
    state.pendingConfirmation = pending;
    el.confirmKicker.textContent = pending.kind === 'open_link' ? 'OPEN VERIFIED LINK' : 'CONFIRM ACTION';
    el.confirmSummary.textContent = `Would you like me to ${pending.summary}?`;
    el.confirmYesBtn.textContent = pending.actionLabel || 'Confirm';
    el.confirmNoBtn.textContent = pending.cancelLabel || 'Not now';
    el.confirmCard.classList.remove('hidden');
  }

  function hideConfirmationCard() {
    state.pendingConfirmation = null;
    el.confirmCard.classList.add('hidden');
  }

  async function resolveConfirmationButton(approved) {
    const pending = state.pendingConfirmation;
    if (!pending) return;
    hideConfirmationCard();

    // Open verified link synchronously inside the click gesture so browser pop-up blocker never fires
    if (approved && pending.kind === 'open_link' && pending.url && /^https?:\/\//i.test(pending.url)) {
      window.open(pending.url, '_blank', 'noopener,noreferrer');
    }

    try {
      const res = await fetch('/api/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId,
          confirmationId: pending.confirmationId,
          approved,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data.spoken) enqueueSentenceForTTS(data.spoken);
        if (approved && (pending.toolName === 'forget' || pending.toolName === 'remember')) {
          refreshMemoryPanel();
        }
      }
    } catch {
      showNotice('Could not complete confirmation.', 3500);
    }
  }

  function renderSourcesCard(results) {
    if (!Array.isArray(results) || results.length === 0) return;
    el.linksList.innerHTML = '';
    for (const r of results.slice(0, 3)) {
      if (!r.url || !/^https?:\/\//i.test(r.url)) continue;
      const row = document.createElement('div');
      row.className = 'source-row';
      row.innerHTML = `
        <div>
          <div class="source-name">${escapeHtml(r.siteName || 'Source')}</div>
          <div class="source-snippet">${escapeHtml(r.title || r.snippet || '')}</div>
        </div>
        <a class="aurora-btn source-open-btn" href="${escapeHtml(r.url)}" target="_blank" rel="noopener noreferrer">Open</a>
      `;
      el.linksList.appendChild(row);
    }
    el.linksCard.classList.remove('hidden');
  }

  function handleToolResult({ name, ok, data }) {
    if (name === 'generate_image') {
      if (ok && data?.dataUrl) {
        showPrismResult(data);
      } else {
        hidePrismCard();
        if (data?.error) showNotice(data.error, 5000);
      }
      return;
    }

    if (!ok || !data) return;

    if (name === 'web_search' && Array.isArray(data.results)) {
      renderSourcesCard(data.results);
    } else if ((name === 'open_link' || name === 'open_app' || name === 'open_tab') && data?.url) {
      // Launch target website, app link or new tab in client browser
      try {
        const w = window.open(data.url, '_blank', 'noopener,noreferrer');
        if (!w) {
          renderSourcesCard([
            {
              siteName: data.app || data.siteName || 'Website',
              title: `Tap Open to launch ${data.app || 'in a new tab'}`,
              url: data.url,
            },
          ]);
        }
      } catch {
        renderSourcesCard([
          {
            siteName: data.app || data.siteName || 'Website',
            title: `Tap Open to launch ${data.app || 'in a new tab'}`,
            url: data.url,
          },
        ]);
      }
    } else if (name === 'start_timer') {
      if (!state.timers.some((t) => t.id === data.id)) {
        state.timers.unshift({ ...data });
      }
      renderTimers();
    } else if (name === 'remember' || name === 'forget') {
      refreshMemoryPanel();
    }
  }

  /* ------------------------------------------------------------------------ */
  /*  Unique Floating Image UI: Aria Prism Canvas                             */
  /* ------------------------------------------------------------------------ */

  function showPrismLoading(prompt = '', style = 'cinematic', size = 'square') {
    state.currentImage = { prompt, style, size, dataUrl: null };
    el.prismMetaBadge.textContent = `PRISM · ${String(style || 'STUDIO').toUpperCase()}`;
    el.prismStatusText.textContent = 'Synthesizing visual…';
    el.prismShimmer.classList.remove('hidden');
    el.prismImg.classList.add('hidden');
    el.prismCard.classList.remove('hidden');
    highlightStylePill(style);
  }

  function showPrismResult(imgData) {
    state.currentImage = imgData;
    const providerTag = imgData.provider ? imgData.provider.toUpperCase() : 'AI';
    el.prismMetaBadge.textContent = `${String(imgData.style || 'STUDIO').toUpperCase()} · ${imgData.size || '1024×1024'} · ${providerTag}`;
    el.prismImg.src = imgData.dataUrl;
    el.prismShimmer.classList.add('hidden');
    el.prismImg.classList.remove('hidden');
    el.prismCard.classList.remove('hidden');
    highlightStylePill(imgData.style);
  }

  function hidePrismCard() {
    el.prismCard.classList.add('hidden');
  }

  function highlightStylePill(style) {
    const target = String(style || '').toLowerCase();
    for (const btn of el.prismStyles.querySelectorAll('.style-pill')) {
      btn.classList.toggle('active', btn.dataset.style === target);
    }
  }

  async function regeneratePrismImage(styleOverride = null) {
    if (!state.currentImage?.prompt) return;
    const nextStyle = styleOverride || state.currentImage.style || 'cinematic';
    const nextSize = state.currentImage.aspect === '16:9' ? 'landscape' : state.currentImage.aspect === '9:16' ? 'portrait' : 'square';
    showPrismLoading(state.currentImage.prompt, nextStyle, nextSize);
    flashActivityIcon('image', 'Regenerating', 3000);

    try {
      const res = await fetch('/api/image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: state.currentImage.prompt,
          style: nextStyle,
          size: nextSize,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.dataUrl) {
        hidePrismCard();
        showNotice(json.error || 'Image generation failed.', 4500);
        enqueueSentenceForTTS('Sorry, I could not regenerate that image.');
        return;
      }
      showPrismResult(json);
      enqueueSentenceForTTS('Here you go, want a different style?');
    } catch {
      hidePrismCard();
      showNotice('Image generation failed.', 4500);
    }
  }

  function saveCurrentPrismImage() {
    if (!state.currentImage?.dataUrl) return;
    const a = document.createElement('a');
    const slug = String(state.currentImage.prompt || 'aria-image')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 32);
    a.href = state.currentImage.dataUrl;
    a.download = `aria-${slug || 'creation'}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  /* ------------------------------------------------------------------------ */
  /*  Proactive SSE Stream (/api/events) — Reminders & Calendar               */
  /* ------------------------------------------------------------------------ */

  function flushProactiveQueue() {
    if (!state.proactiveQueue.length) return;
    if (!state.proactiveSpeech || state.doNotDisturb) {
      state.proactiveQueue = [];
      return;
    }
    if (state.userCurrentlyTalking || state.ttsPlaying || state.uiState === 'PROCESSING') {
      return; // Wait until user & Aria are quiet
    }
    const next = state.proactiveQueue.shift();
    if (next?.spoken) {
      flashActivityIcon(next.kind === 'event_due' ? 'calendar' : 'reminder', next.kind === 'event_due' ? 'Event Due' : 'Reminder', 4500);
      enqueueSentenceForTTS(next.spoken);
    }
  }

  function connectProactiveEvents() {
    if (typeof EventSource === 'undefined') return;
    const es = new EventSource('/api/events');
    const onDue = (ev) => {
      try {
        const data = JSON.parse(ev.data);
        if (!state.proactiveSpeech || state.doNotDisturb || data.proactiveAllowed === false) return;
        state.proactiveQueue.push(data);
        flushProactiveQueue();
      } catch {
        // ignore malformed event
      }
    };
    es.addEventListener('reminder_due', onDue);
    es.addEventListener('event_due', onDue);
  }

  /* ------------------------------------------------------------------------ */
  /*  Timers Polling                                                          */
  /* ------------------------------------------------------------------------ */

  function renderTimers() {
    const active = state.timers.filter((t) => !t.completed || Date.now() - t.endsAt < 10_000);
    if (active.length === 0) {
      el.timerCard.classList.add('hidden');
      return;
    }
    el.timerCard.classList.remove('hidden');
    el.timersList.innerHTML = '';

    const now = Date.now();
    for (const t of active) {
      const remMs = Math.max(0, t.endsAt - now);
      const sec = Math.ceil(remMs / 1000);
      const mins = Math.floor(sec / 60);
      const remSec = String(sec % 60).padStart(2, '0');
      const done = remMs === 0;

      if (done && !state.announcedTimerIds.has(t.id)) {
        state.announcedTimerIds.add(t.id);
        state.proactiveQueue.push({ kind: 'reminder_due', spoken: `Your ${t.label} timer is complete.` });
        flushProactiveQueue();
      }

      const row = document.createElement('div');
      row.className = 'timer-row';
      row.innerHTML = `<span>${escapeHtml(t.label)}</span><span class="timer-digits">${done ? 'DONE' : `${mins}:${remSec}`}</span>`;
      el.timersList.appendChild(row);
    }
  }

  async function pollServerTimers() {
    try {
      const res = await fetch('/api/timers');
      if (!res.ok) return;
      const d = await res.json();
      if (Array.isArray(d.timers)) {
        state.timers = d.timers;
        renderTimers();
      }
    } catch {
      // ignore
    }
  }

  /* ------------------------------------------------------------------------ */
  /*  Settings Drawer, Memory Panel CRUD & My Data Privacy Controls           */
  /* ------------------------------------------------------------------------ */

  function openDrawer(tabName = 'controls') {
    el.settingsDrawer.classList.remove('hidden');
    switchDrawerTab(tabName);
    if (tabName === 'memory') refreshMemoryPanel();
  }

  function switchDrawerTab(tabName) {
    for (const b of el.tabBtns) b.classList.toggle('active', b.dataset.tab === tabName);
    for (const p of el.tabPanes) p.classList.toggle('hidden', p.id !== `tab-${tabName}`);
  }

  async function pushServerSettings() {
    const body = {
      features: {
        memory: el.featMemory.checked,
        reminders: el.featReminders.checked,
        web_search: el.featSearch.checked,
        image_generation: el.featImages.checked,
        utilities: el.featUtilities.checked,
        screen_vision: el.featScreen.checked,
        desktop_control: el.featDesktop.checked,
      },
      proactiveSpeech: el.proactiveToggle.checked,
      doNotDisturb: el.dndToggle.checked,
    };
    state.proactiveSpeech = body.proactiveSpeech;
    state.doNotDisturb = body.doNotDisturb;
    persistLocalPrefs();

    try {
      await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch {
      showNotice('Could not save settings.', 3000);
    }
  }

  async function refreshMemoryPanel() {
    try {
      const res = await fetch('/api/memory');
      if (!res.ok) return;
      const { memory } = await res.json();
      el.profName.value = memory.profile?.name || '';
      el.profTitle.value = memory.profile?.title || 'none';
      el.profCity.value = memory.profile?.city || '';
      el.profTimezone.value = memory.profile?.timezone || '';

      const items = [
        ...(memory.facts || []).map((x) => ({ kind: 'fact', id: x.id, label: x.text })),
        ...(memory.preferences || []).map((x) => ({ kind: 'preference', id: x.id, label: x.text })),
        ...(memory.people || []).map((x) => ({
          kind: 'person',
          id: x.id,
          name: x.name,
          relation: x.relation,
          label: x.relation ? `${x.name} (${x.relation}) — ${x.notes}` : `${x.name} — ${x.notes}`,
          rawNotes: x.notes,
        })),
      ];

      if (items.length === 0) {
        el.memoryList.innerHTML = '<p class="privacy-note">No saved memories yet.</p>';
        return;
      }

      el.memoryList.innerHTML = '';
      for (const item of items) {
        const row = document.createElement('div');
        row.className = 'mem-row';
        row.innerHTML = `
          <div>
            <span class="mem-badge">${escapeHtml(item.kind)}</span>
            <div class="mem-text">${escapeHtml(item.label)}</div>
          </div>
          <div class="mem-actions">
            <button type="button" class="mem-mini-btn edit-btn">Edit</button>
            <button type="button" class="mem-mini-btn del-btn">Delete</button>
          </div>
        `;

        row.querySelector('.edit-btn').addEventListener('click', async () => {
          const updated = window.prompt(`Edit ${item.kind}:`, item.rawNotes || item.label);
          if (updated === null || !updated.trim()) return;
          const resPut = await fetch('/api/memory/item', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: item.id, kind: item.kind, name: item.name, relation: item.relation, text: updated.trim() }),
          });
          if (!resPut.ok) {
            const err = await resPut.json().catch(() => ({}));
            showNotice(err.error || 'Could not update memory.', 4000);
          } else {
            refreshMemoryPanel();
          }
        });

        row.querySelector('.del-btn').addEventListener('click', async () => {
          await fetch('/api/memory/item', {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: item.id }),
          });
          refreshMemoryPanel();
        });

        el.memoryList.appendChild(row);
      }
    } catch {
      // ignore
    }
  }

  function openPrivacyConfirm(scope, message) {
    state.pendingPrivacyScope = scope;
    el.privacyModalText.textContent = message;
    el.privacyConfirmModal.classList.remove('hidden');
  }

  /* ------------------------------------------------------------------------ */
  /*  Event Wiring                                                            */
  /* ------------------------------------------------------------------------ */

  function toggleMic() {
    if (state.uiState === 'SPEAKING' || state.uiState === 'PROCESSING') {
      triggerBargeIn();
      if (!state.listeningEnabled) engageMic();
    } else if (state.listeningEnabled) {
      disengageMic();
    } else {
      engageMic();
    }
  }

  el.auroraTrigger.addEventListener('click', toggleMic);
  el.micBtn.addEventListener('click', toggleMic);
  el.interruptBtn.addEventListener('click', triggerBargeIn);

  el.confirmYesBtn.addEventListener('click', () => resolveConfirmationButton(true));
  el.confirmNoBtn.addEventListener('click', () => resolveConfirmationButton(false));
  el.linksCloseBtn.addEventListener('click', () => el.linksCard.classList.add('hidden'));

  // Prism Image Card controls
  el.prismSaveBtn.addEventListener('click', saveCurrentPrismImage);
  el.lightboxDownloadBtn.addEventListener('click', saveCurrentPrismImage);
  el.prismFullBtn.addEventListener('click', () => {
    if (!state.currentImage?.dataUrl) return;
    el.lightboxImg.src = state.currentImage.dataUrl;
    el.imageLightbox.classList.remove('hidden');
  });
  el.lightboxCloseBtn.addEventListener('click', () => el.imageLightbox.classList.add('hidden'));
  el.imageLightbox.addEventListener('click', (e) => {
    if (e.target === el.imageLightbox) el.imageLightbox.classList.add('hidden');
  });
  el.prismRegenBtn.addEventListener('click', () => regeneratePrismImage());
  el.prismCloseBtn.addEventListener('click', hidePrismCard);
  el.prismDismissBtn.addEventListener('click', hidePrismCard);
  el.prismStyles.addEventListener('click', (e) => {
    const pill = e.target.closest('.style-pill');
    if (pill && pill.dataset.style) regeneratePrismImage(pill.dataset.style);
  });

  // Drawer & Tabs
  el.settingsOpenBtn.addEventListener('click', () => openDrawer('controls'));
  el.memoryOpenBtn.addEventListener('click', () => openDrawer('memory'));
  el.settingsCloseBtn.addEventListener('click', () => el.settingsDrawer.classList.add('hidden'));
  el.settingsDrawer.addEventListener('click', (e) => {
    if (e.target === el.settingsDrawer) el.settingsDrawer.classList.add('hidden');
  });
  for (const btn of el.tabBtns) {
    btn.addEventListener('click', () => {
      switchDrawerTab(btn.dataset.tab);
      if (btn.dataset.tab === 'memory') refreshMemoryPanel();
    });
  }

  // Feature & Presence Toggles
  for (const box of [el.featMemory, el.featReminders, el.featSearch, el.featImages, el.featUtilities, el.featScreen, el.featDesktop, el.proactiveToggle, el.dndToggle]) {
    box.addEventListener('change', pushServerSettings);
  }
  el.wakeModeToggle.addEventListener('change', () => {
    state.wakeMode = el.wakeModeToggle.checked;
    persistLocalPrefs();
  });
  el.bargeInToggle.addEventListener('change', () => {
    state.bargeInEnabled = el.bargeInToggle.checked;
    persistLocalPrefs();
  });
  el.speedSlider.addEventListener('input', () => {
    state.speakingSpeed = Number(el.speedSlider.value);
    el.speedVal.textContent = `${state.speakingSpeed.toFixed(2).replace(/0$/, '')}x`;
    persistLocalPrefs();
  });
  el.silenceSlider.addEventListener('input', () => {
    state.silenceMs = Number(el.silenceSlider.value);
    el.silenceVal.textContent = `${state.silenceMs} ms`;
    persistLocalPrefs();
  });
  el.voiceSelect.addEventListener('change', () => {
    state.browserVoiceUri = el.voiceSelect.value;
    persistLocalPrefs();
  });
  el.providerSelect.addEventListener('change', () => {
    state.provider = el.providerSelect.value;
    persistLocalPrefs();
  });
  el.testVoiceBtn.addEventListener('click', () => {
    cancelAllAudio();
    enqueueSentenceForTTS('At your service. All Phase One systems are quiet and ready.');
  });
  el.muteBtn.addEventListener('click', () => {
    state.muted = !state.muted;
    if (state.muted) cancelAllAudio();
    el.muteBtn.textContent = state.muted ? 'Unmute Audio' : 'Mute Audio';
  });

  // Memory Forms
  el.profileForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const res = await fetch('/api/memory/profile', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: el.profName.value,
        title: el.profTitle.value,
        city: el.profCity.value,
        timezone: el.profTimezone.value,
      }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      showNotice(err.error || 'Could not update profile.', 4000);
    } else {
      flashActivityIcon('memory', 'Profile Saved', 2400);
    }
  });

  el.newMemKind.addEventListener('change', () => {
    el.newMemPerson.classList.toggle('hidden', el.newMemKind.value !== 'person');
  });

  el.addMemoryForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const res = await fetch('/api/memory/item', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: el.newMemKind.value,
        name: el.newMemPerson.value,
        text: el.newMemText.value,
      }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      showNotice(err.error || 'Could not save memory.', 4000);
      return;
    }
    el.newMemText.value = '';
    el.newMemPerson.value = '';
    refreshMemoryPanel();
  });

  // Privacy / My Data Controls
  el.viewMyDataBtn.addEventListener('click', async () => {
    const res = await fetch('/api/data');
    if (res.ok) {
      const json = await res.json();
      el.dataViewer.textContent = JSON.stringify(json, null, 2);
      el.dataViewer.classList.remove('hidden');
    }
  });
  el.deleteRemindersBtn.addEventListener('click', () => {
    openPrivacyConfirm('reminders_events', 'Delete all saved reminders and calendar events from your local data folder?');
  });
  el.deleteMemoryBtn.addEventListener('click', () => {
    openPrivacyConfirm('memory', 'Delete your saved profile, facts, preferences, and people from memory.json?');
  });
  el.forgetEverythingBtn.addEventListener('click', () => {
    openPrivacyConfirm('all', 'Forget everything? This permanently wipes your local memory, reminders, calendar events, and tasks.');
  });

  el.privacyConfirmNo.addEventListener('click', () => {
    state.pendingPrivacyScope = null;
    el.privacyConfirmModal.classList.add('hidden');
  });
  el.privacyConfirmYes.addEventListener('click', async () => {
    const scope = state.pendingPrivacyScope;
    state.pendingPrivacyScope = null;
    el.privacyConfirmModal.classList.add('hidden');
    if (!scope) return;

    const scopes = scope === 'reminders_events' ? ['reminders', 'events'] : [scope];
    for (const s of scopes) {
      await fetch('/api/data/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: s, confirmed: true }),
      });
    }
    refreshMemoryPanel();
    el.dataViewer.classList.add('hidden');
    enqueueSentenceForTTS('Done. That local data has been cleared.');
  });

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Escape') {
      if (!el.imageLightbox.classList.contains('hidden')) return el.imageLightbox.classList.add('hidden');
      if (!el.privacyConfirmModal.classList.contains('hidden')) return el.privacyConfirmModal.classList.add('hidden');
      if (!el.settingsDrawer.classList.contains('hidden')) return el.settingsDrawer.classList.add('hidden');
      triggerBargeIn();
      return;
    }
    if (e.code === 'Space') {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON') return;
      if (!el.settingsDrawer.classList.contains('hidden')) return;
      e.preventDefault();
      toggleMic();
    }
  });

  /* ------------------------------------------------------------------------ */
  /*  Bootstrap                                                               */
  /* ------------------------------------------------------------------------ */

  async function fetchUsageMetrics() {
    try {
      const headers = {};
      if (state.accessCode) headers['X-Access-Code'] = state.accessCode;
      const res = await fetch('/api/usage', { headers });
      if (res.ok) {
        const u = await res.json();
        if (el.metricTokens) {
          const used = (u.today?.tokensIn || 0) + (u.today?.tokensOut || 0);
          const max = u.budget?.dailyTokenBudget || 100000;
          el.metricTokens.textContent = `${used.toLocaleString()} / ${max.toLocaleString()}`;
        }
        if (el.metricTts) {
          const used = u.today?.ttsChars || 0;
          const max = u.budget?.dailyTtsCharBudget || 20000;
          el.metricTts.textContent = `${used.toLocaleString()} / ${max.toLocaleString()}`;
        }
        if (el.metricImages) {
          const used = u.today?.images || 0;
          const max = u.budget?.dailyImageLimit || 20;
          el.metricImages.textContent = `${used} / ${max}`;
        }
      }
    } catch {
      // ignore
    }
  }

  async function bootstrap() {
    el.speedSlider.value = String(state.speakingSpeed);
    el.speedVal.textContent = `${state.speakingSpeed.toFixed(2).replace(/0$/, '')}x`;
    el.silenceSlider.value = String(state.silenceMs);
    el.silenceVal.textContent = `${state.silenceMs} ms`;
    el.wakeModeToggle.checked = state.wakeMode;
    el.bargeInToggle.checked = state.bargeInEnabled;
    el.providerSelect.value = state.provider;

    if (el.langSelect) {
      el.langSelect.value = state.language;
      el.langSelect.addEventListener('change', () => {
        state.language = el.langSelect.value;
        localStorage.setItem('aria_language', state.language);
        if (state.recognition) {
          state.recognition.lang = state.language;
          if (state.listeningEnabled) startRecognitionLoop();
        }
        loadBrowserVoices();
      });
    }

    if (el.accessCodeInput) {
      el.accessCodeInput.value = state.accessCode;
      el.accessCodeInput.addEventListener('change', () => {
        state.accessCode = el.accessCodeInput.value.trim();
        localStorage.setItem('aria_access_code', state.accessCode);
        fetchUsageMetrics();
      });
    }

    if (el.refreshUsageBtn) {
      el.refreshUsageBtn.addEventListener('click', fetchUsageMetrics);
    }

    el.settingsOpenBtn.addEventListener('click', () => {
      fetchUsageMetrics();
    });

    requestAnimationFrame(drawAriaFace);
    if ('speechSynthesis' in window) {
      loadBrowserVoices();
      window.speechSynthesis.addEventListener('voiceschanged', loadBrowserVoices);
    }

    try {
      const cfgRes = await fetch('/api/config');
      if (cfgRes.ok) {
        const cfg = await cfgRes.json();
        state.serverConfig = cfg;
        if (cfg.llmProviders?.gemini || cfg.llmProviders?.openai) {
          if (state.provider === 'demo') {
            state.provider = 'auto';
            if (el.providerSelect) el.providerSelect.value = 'auto';
            persistLocalPrefs();
          }
        }
        const f = cfg.settings?.features || {};
        el.featMemory.checked = f.memory !== false;
        el.featReminders.checked = f.reminders !== false;
        el.featSearch.checked = f.web_search !== false;
        el.featImages.checked = f.image_generation !== false;
        el.featUtilities.checked = f.utilities !== false;
        el.featScreen.checked = f.screen_vision !== false;
        el.featDesktop.checked = f.desktop_control !== false;
        el.proactiveToggle.checked = cfg.settings?.proactiveSpeech !== false;
        el.dndToggle.checked = Boolean(cfg.settings?.doNotDisturb);
        state.proactiveSpeech = el.proactiveToggle.checked;
        state.doNotDisturb = el.dndToggle.checked;

        el.ttsStatusHint.textContent =
          cfg.defaultTts === 'browser'
            ? 'Using auto-ranked Browser Neural Voices.'
            : `Active cloud TTS: ${cfg.defaultTts.toUpperCase()} (browser fallback).`;
      }
    } catch {
      showNotice('Cannot reach Aria server. Run "node server.js".', 6000);
    }

    fetchUsageMetrics();
    connectProactiveEvents();
    setHudState('STANDBY');
    setInterval(renderTimers, 500);
    setInterval(pollServerTimers, 2500);
  }

  bootstrap();
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  initAriaApp();
}
