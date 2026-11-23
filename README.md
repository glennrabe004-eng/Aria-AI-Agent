# A R I A — Voice AI Assistant

**Aria** is a zero-dependency, Jarvis/Siri-style voice AI assistant built with pure Node.js (built-in modules + built-in `fetch` only) featuring:
- **Glowing Violet Face UI** with animated vertical oval eyes and a dynamic smiling mouth that opens and closes as Aria speaks.
- **Full Desktop Control & Vision**: Open apps/folders, check desktop files, close active windows, close tabs, stop speech/actions, and look at your screen.
- **Multi-Language Intelligence**: Speak, listen, and converse in English, Filipino / Tagalog, Spanish, French, German, Japanese, and Chinese.
- **Enterprise Cost & Abuse Protection**: Token caps, daily token/TTS/image budgets, sliding-window rate limiters, LRU caching, and access code locks.
- **Zero External Dependencies**: Runs entirely on native Node.js v18+ and standard Web APIs.

---

## Capabilities & Architecture

### 1. Glowing Face UI & Talking Animation
- **Pitch-Dark Obsidian Canvas**: Deep dark void `#05040a` with soft radiant purple aura.
- **Glowing Purple Oval Eyes**: Expressive vertical ellipses with soft bloom, breathing motion, and human-like blinking every 4–7 seconds.
- **Dynamic Talking Mouth**: Curves into a resting smile when idle, and smoothly opens and closes dynamically synced to audio amplitude and syllable cadence when Aria speaks.
- **Aria-Only Subtitles**: Displays *only* Aria's spoken output — never renders raw user transcripts or markdown.

### 2. Desktop Vision & Control (Windows Native)
- **Check Desktop**: Spoken `"Check my desktop"` or `"What is on my desktop"` invokes `list_desktop_files` to report files, icons, and shortcuts.
- **Look at Screen**: `"Look at my screen"` takes an ephemeral screenshot analyzed via Gemini Vision without saving images to disk.
- **Open Apps & Folders**: Instant launch for allowed apps (Notepad, Chrome, Settings, Calculator, Paint, etc.) and personal folders (Downloads, Documents, Desktop, etc.).
- **Close Window**: `"Close window"` or `"Close this window"` calls `closeWindow` via PowerShell native window manager.
- **Close Tab**: `"Close tab"` or `"Close this tab"` issues `Ctrl+W` to close the active browser/application tab.
- **Stop Action**: Spoken `"Aria stop"`, `"Quiet"`, `"Cancel"`, or clicking **INTERRUPT** immediately halts speech, cancels audio, and clears tool execution.

### 3. Multi-Language Intelligence
- **Language Selector**: One-click dropdown in the top bar to toggle between:
  - English (US) (`en-US`)
  - Filipino / Tagalog (`fil-PH`) — natural conversational Taglish
  - Spanish (`es-ES`)
  - French (`fr-FR`)
  - German (`de-DE`)
  - Japanese (`ja-JP`)
  - Mandarin Chinese (`zh-CN`)
- **Native Voice Matching**: Browser voice ranker (`rankBrowserVoices`) automatically selects neural voices in the chosen language.
- **Speech Recognition Sync**: Web Speech API (`recognition.lang`) adapts immediately to the selected language.

### 4. Zero-Dependency Cost & Abuse Guard (`lib/cost-guard.js`)
All configuration is overridable via `.env`:
- **Token Caps**: Default `MAX_OUTPUT_TOKENS_SHORT=200`, detailed `MAX_OUTPUT_TOKENS_DETAILED=500` (triggered only on `"explain"`, `"tell me more"`, or `"in detail"`).
- **History & Memory Trimming**: Caps conversation history to `MAX_HISTORY_TURNS=8` and memory facts to `MAX_MEMORY_FACTS=8` or `MAX_MEMORY_CHARS=800`.
- **Input Hard Cap**: Caps user input to `MAX_INPUT_CHARS=500` per turn.
- **Daily Budgets**: Persisted in `data/usage.json` and automatically reset at midnight in `TIMEZONE` (`Asia/Manila`):
  - `DAILY_TOKEN_BUDGET=100000` (global)
  - `DAILY_TOKEN_BUDGET_PER_IP=25000`
  - `DAILY_TTS_CHAR_BUDGET=20000`
  - `DAILY_IMAGE_LIMIT=20`
- **Budget Exceeded Fallback**: When daily quota is reached, server sends SSE event `budget_exceeded` and Aria announces: *"I've reached my daily limit, so I'm switching to basic mode"* and automatically falls back to the offline demo engine and browser voices.
- **Per-IP Sliding-Window Rate Limiting**:
  - `/api/chat`: 30 req/min
  - `/api/tts/*`: 15 req/min
  - `/api/image`: 6 req/min
  - `/api/auth`: 5 req/min
- **Three Multi-Tier Caches**:
  - Search Lookup Cache: 10 min TTL (avoids re-querying identical searches).
  - Factual LLM Cache: 15 min TTL (returns instant answers for common stateless questions).
  - TTS Audio Cache: 60 min TTL (caches MP3 buffers keyed by text + voice).
- **Kill Switches & Air-Gap Mode**:
  - `PAID_APIS_DISABLED=true`: Stops all paid APIs and routes to offline demo mode.
  - `DEMO_ONLY=true`: Cuts all outbound network calls entirely.
- **Access Code Lock**: Set `ACCESS_CODE=yourpassword` to protect the agent. Verified via constant-time comparison (`crypto.timingSafeEqual`).

---

## Where and How to Deploy

### Option A: Local PC Execution on Windows (Recommended for Desktop Control)
> [!IMPORTANT]
> Desktop control (`open_app`, `look_at_screen`, `close_window`, `close_tab`, `press_keys`) invokes native Windows OS APIs (PowerShell, `user32.dll`, `cmd`). To allow Aria to see and control your physical computer, run Aria locally on your Windows PC.

1. **Clone & Setup**:
   ```powershell
   git clone <repo-url>
   cd "Voice AI Agent"
   cp .env.example .env
   ```
2. **Add API Keys** to `.env` (Gemini, OpenAI, or run free with offline demo + Pollinations).
3. **Start Server**:
   ```powershell
   npm start
   ```
4. **Open in Chrome or Edge**:
   Navigate to `http://localhost:3000`. Click the glowing face or press `Space` to speak!

#### Running Locally in the Background (Auto-Start on Boot)
Using PM2:
```powershell
npm install -g pm2
pm2 start server.js --name aria-agent
pm2 startup
pm2 save
```

#### Accessing Local Aria Securely from Other Devices
To access your local Windows Aria from your phone or tablet on the same Wi-Fi:
- Open `http://<YOUR_PC_LOCAL_IP>:3000`
- Or use a secure tunnel such as **Cloudflare Tunnel** (`cloudflared tunnel --url http://localhost:3000`) or **Tailscale**.

---

### Option B: Cloud Deployment (Render, Railway, Fly.io, VPS)
You can deploy Aria to cloud hosting platforms. In cloud hosting, conversational chat, multi-language speech, long-term memory, web search, reminders, and image generation work anywhere in the world.

> [!NOTE]
> On a remote cloud Linux server, Windows desktop automation tools will not have access to your personal desktop screen. Desktop control tools are safely disabled or restricted to the local machine.

#### Deploying on Render / Railway
1. **Repository**: Push the code to GitHub.
2. **Build & Start Command**:
   - Build Command: *(leave empty or `npm test`)*
   - Start Command: `node server.js`
3. **Environment Variables**:
   In your hosting dashboard, configure:
   - `PORT=3000` (or provided by host)
   - `GEMINI_API_KEY` or `OPENAI_API_KEY`
   - `ACCESS_CODE=your-secret-password` (strongly recommended on public URLs)
   - `TIMEZONE=Asia/Manila` (or your timezone)
   - `DAILY_TOKEN_BUDGET=100000`
4. **Open URL**:
   Open the HTTPS URL provided by Render/Railway. Enter your Access Code in Settings, select your preferred language, and talk to Aria!

---

## Running the Automated Test Suite

All 45 unit and integration tests run with pure Node.js test runner:

```bash
npm test
```

Test coverage includes:
- `tests/cost-guard.test.js`: Token limits, sliding-window rate limiter, daily usage persistence, access code timing-safe auth, LRU TTL cache, and factual cache.
- `tests/desktop-close.test.js`: Fast intents for `"close window"`, `"close tab"`, `"stop"`, and `"check desktop"`, plus desktop tool execution.
- `tests/multilingual.test.js`: Language directive injection for Filipino, Spanish, Japanese, etc., and target language voice ranking.
- `tests/phase1.test.js`: Tool registry, time parser, memory store, secret guard, URL whitelist, image validation.
- `tests/phase2.test.js`: Desktop app resolving, vision coordinates, and confirmation gates.
- `tests/chunker.test.js`: SentenceChunker and SSE stream processing.
- `tests/sanitize.test.js`: Spoken text normalization and unit conversions.

---

## License
MIT. Built with zero external dependencies.
