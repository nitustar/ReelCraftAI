# ReelCraftAI — Architecture Review & Local-First Re-Engineering Roadmap

## 1. Executive Summary

ReelCraftAI was originally built as a thin orchestrator ("Bitsnlogic Content Agent") wrapping two external dependencies:
1. **Claude Code CLI (`claude`)** for all AI reasoning, browser automation (`@playwright/mcp`), web search/fetch (`WebSearch`, `WebFetch`), and video code editing.
2. **External Companion Project (`../tech-shorts`)** for TTS voice generation, music, Remotion TSX scene authoring, contact-sheet inspection, and MP4 rendering.

Both dependencies are incompatible with a self-contained, local-first macOS (Apple Silicon) architecture powered by **Ollama (`qwen3.5:4b`)** and **FFmpeg 9.1**.

---

## 2. Audit of Existing Modules

| File | Current Responsibility | Claude / External / Windows Dependencies Found | Target Re-Engineering |
| --- | --- | --- | --- |
| `lib/llm.mjs` | `ask()`, `work()`, `costSoFar()` | Spawns `claude -p --output-format json`; Windows `shell: true` quoting; relies on Claude `WebSearch,WebFetch`, MCP, and `Edit/Write/Bash`. | Modular `lib/llm.mjs` backed by `lib/providers/ollama.mjs` (`qwen3.5:4b`, `think: false` for structured JSON, retries, timeouts) + `lib/tools.mjs` (sandboxed file/command tools for `work()`). |
| `agents.mjs` | 14-stage content pipeline | `researchBrowser` uses Claude + `@playwright/mcp`; `factcheck` uses Claude `WebSearch,WebFetch`; `video`, `framecheck`, `cover`, `seed` rely on missing `../tech-shorts` and Claude Code `work()`. | Pure Node + Playwright research (`lib/research.mjs`), DuckDuckGo/Wikipedia + page extraction fact-checker (`lib/factcheck.mjs`), self-contained TTS + FFmpeg video engine (`lib/video/`). |
| `agent.mjs` | CLI runner (`run`, `plan`, `tick`, `step`, `schedule`) | `applyEdit()` calls Claude `work()` on `../tech-shorts`; `schedule` uses Windows `schtasks`; logs Claude dollar cost. | Cross-platform `launchd` (`~/Library/LaunchAgents`) on macOS + cron/schtasks support; job queue & retries; multi-channel & multi-language CLI flags; local LLM telemetry. |
| `lib/store.mjs` | JSON persistence (`data/*.json`) | Non-atomic writes (`writeFileSync`); cached `cfg()` never reloads; single-channel flat `data/`; no locking or job queue. | Atomic write (`temp` + `rename`), file-lock queue, multi-channel state namespaces (`data/channels/<id>/`), persistent Telegram offset & job queue. |
| `lib/youtube.mjs` | YouTube Data API v3, OAuth, Analytics | Windows-only `exec('start "" ...')` in `login()`; reads whole MP4 buffer into RAM; single token path; ignores language metadata & comment posting. | Cross-platform browser opener (`open` on macOS), streaming upload/error handling, per-channel token files, language tags, pinned-comment posting support. |
| `lib/telegram.mjs` | Approval bot & polling | In-memory `let offset = 0` resets every run (replays old updates); single global chat/token; no file size/MIME safety or timeout. | Persistent polling offset in store, per-channel bot config, timeout/retry on Telegram API, clean edit/approve state machine. |
| `lib/dashboard.mjs` & `dashboard.html` | Live graph UI on `127.0.0.1:4777` | Windows `exec('start "" ...')`; references `../tech-shorts` & Claude branding; unauthenticated `POST` endpoints; single channel. | macOS-safe `open`, self-contained media allowlist (`out/` + `data/`), local auth/Origin guard on mutating routes, multi-channel/language controls, Qwen/local status UI. |
| `config.json` | Single-channel config | Points `video.project` to `../tech-shorts`; `models` set to `"sonnet"` / `"opus"`. | Multi-niche, multi-channel, multi-language (`en` / `hi`) config with local Ollama model settings and self-contained video engine settings. |

---

## 3. Target Local-First Architecture

```text
ReelCraftAI/
├── agent.mjs                    # CLI entrypoint (run, plan, tick, step, dashboard, schedule, channels)
├── agents.mjs                   # Pipeline stages (1-15) using local Qwen + modular engines
├── config.json                  # Global + per-channel defaults (niches, languages, styles, AI, video)
├── lib/
│   ├── llm.mjs                  # Public AI interface: ask(), work(), costSoFar(), usageSoFar(), checkAI()
│   ├── providers/
│   │   └── ollama.mjs           # Native fetch Ollama client (qwen3.5:4b, JSON schema, retries, timeouts)
│   ├── tools.mjs                # Sandboxed tool execution for work() (path confinement + command allowlist)
│   ├── store.mjs                # Atomic JSON persistence, file locks, multi-channel state, job queue
│   ├── research.mjs             # Playwright YouTube scraper + YT API research (no Claude MCP)
│   ├── factcheck.mjs            # Web search + Playwright/HTTP evidence extractor + Qwen verifier
│   ├── video/
│   │   ├── tts.mjs              # Modular TTS engine (macOS `say` en/hi voices + extensible Piper/Kokoro hooks)
│   │   ├── assets.mjs           # Modular visual scene & SVG/HTML canvas renderer (9:16 & 16:9)
│   │   ├── subtitles.mjs        # Word/line timing + Devanagari-capable PNG/overlay subtitle renderer
│   │   ├── engine.mjs           # FFmpeg 9.1 composition, audio mixing, loudnorm, cover frame, contact sheet
│   │   └── qa.mjs               # Deterministic + visual frame QA checks (duration, black frames, bounds, overlap)
│   ├── youtube.mjs              # YouTube Data API v3, OAuth (macOS-safe), uploads, replies, analytics
│   ├── telegram.mjs             # Telegram approval bot with persistent update offset & edit workflow
│   ├── dashboard.mjs            # Secured local HTTP server (127.0.0.1)
│   └── dashboard.html           # Interactive pipeline graph & channel controls
├── prompts/                     # English & Hindi aware prompt templates
├── test/                        # Node.js unit & integration tests (`node --test`)
└── docs/                        # Architecture & installation guides
```

### Key Technical Decisions Found During Environment Audit

1. **FFmpeg 9.1 Filter Set on This Machine**:
   - The installed Homebrew `ffmpeg 9.1` includes `libx264`, `libopus`, `libmp3lame`, `videotoolbox`, `audiotoolbox`, `overlay`, `fade`, `xfade`, `zoompan`, `scale`, `pad`, `concat`, `amix`, `loudnorm`, `afade`, `apad`, and `drawbox`, **but was compiled without `libass` (`subtitles`/`ass`) or `libfreetype` (`drawtext`)**.
   - **Solution**: Render crisp, anti-aliased visual scenes, progress/chapter overlays, and **Devanagari-compatible subtitles** (`Kohinoor Devanagari` / `Devanagari Sangam MN` / `Inter`) as RGBA layers via **Google Chrome / Playwright headless HTML+SVG rendering** (with Pillow fallback), then composite, animate, mix audio (`amix` + `loudnorm`), and encode MP4 via **FFmpeg 9.1**. This gives superior typography, Devanagari shaping, box-world vector art, neon glow effects, and zero dependency on `libass`/`drawtext`.

2. **Local TTS for English and Hindi**:
   - macOS `/usr/bin/say` is available natively offline with both English (`Samantha`, `Daniel`, `Rishi`) and Hindi (`Lekha` - `hi_IN`) voices, producing AIFF converted cleanly by FFmpeg to 48kHz WAV with exact per-line duration measurement (`ffprobe`).
   - Designed as a modular provider (`lib/video/tts.mjs`) so optional local engines like `piper` or `kokoro` can be plugged in if installed later.

3. **Ollama `qwen3.5:4b` Structured Output & Thinking Control**:
   - Verified locally: `format: <json_schema>` with `think: false` produces valid schema-constrained JSON in ~6 seconds, whereas leaving `think` enabled adds ~100+ seconds of hidden chain-of-thought tokens.
   - `lib/providers/ollama.mjs` enforces `think: false` for structured JSON and routine calls, includes strict JSON schema validation + automatic repair retries, enforces local-only models (blocks `:cloud`), and logs token/latency metrics.

---

## 4. Implementation Roadmap & Acceptance Criteria

| Milestone | Scope | Acceptance Criteria |
| --- | --- | --- |
| **M1** | Architecture review + local Ollama `qwen3.5:4b` provider + controlled `work()` tool layer | `ask()`, `work()`, `costSoFar()` run on Ollama without `claude`; schema validation, retries, timeouts, path/command sandboxing pass unit & live tests. |
| **M2** | Replace Claude `research`, `factcheck`, and `work()` usages in `agents.mjs` & `agent.mjs` | Playwright research extracts real YouTube Shorts stats & screenshots; fact-checker retrieves real web sources with URLs and verifies claims via Qwen. |
| **M3** | Self-contained TTS (EN/HI) + visual asset engine + FFmpeg 9.1 video & QA engine | Produces real playable 9:16 (`1080x1920`) and 16:9 (`1920x1080`) MP4s with voice, background audio, loudnorm, Devanagari-capable burned subtitles, cover JPG, contact sheet, and QA check. |
| **M4** | Complete YouTube, Telegram & Dashboard integrations | macOS OAuth browser open, upload + thumbnail + comment reply + analytics, persistent Telegram offset, secured local dashboard with no Claude/Windows leftovers. |
| **M5** | Multi-language (`en`/`hi`), multi-niche, multi-channel, atomic store, job queue, macOS `launchd` scheduling | Concurrent-safe `store.mjs`, isolated per-channel state/credentials, retryable job queue, `launchd` plist generation on macOS. |
| **M6** | End-to-end verification, documentation & reproducible install guide | Full test suite passes, live pipeline test produces artifacts + video end-to-end, `README.md` and `SETUP.md` fully updated. |
