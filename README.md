<div align="center">

![ReelCraftAI Content Agent](assets/banner.svg)

<br/>

![Node.js](https://img.shields.io/badge/Node.js-20%2B-339933?style=for-the-badge&logo=node.js&logoColor=white)
![Ollama](https://img.shields.io/badge/Ollama-qwen3.5%3A4b_Local-000000?style=for-the-badge)
![FFmpeg](https://img.shields.io/badge/FFmpeg-9.1_Video_Engine-007808?style=for-the-badge&logo=ffmpeg&logoColor=white)
![Playwright](https://img.shields.io/badge/Playwright-Chrome_Research-2EAD33?style=for-the-badge&logo=playwright&logoColor=white)
![YouTube API](https://img.shields.io/badge/YouTube-Data_%26_Analytics_API-FF0000?style=for-the-badge&logo=youtube&logoColor=white)
![Telegram](https://img.shields.io/badge/Telegram-Approval_Bot-26A5E4?style=for-the-badge&logo=telegram&logoColor=white)

</div>

---

## Overview

**ReelCraftAI** is a self-contained, local-first autonomous video production and publishing pipeline for macOS (Apple Silicon).

All AI inference runs locally via **Ollama (`qwen3.5:4b`)** at zero API cost (`$0.00`). Video synthesis, English/Hindi TTS, Devanagari-capable subtitle overlays, procedural ambient audio mixing, loudness normalization, cover extraction, and frame QA are completely self-contained inside ReelCraftAI using **FFmpeg 9.1**, macOS `say`, and **Playwright + Chrome**.

> **Setup & Architecture Docs:** See [`SETUP.md`](SETUP.md) for reproducible installation and [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the module architecture.

---

## Local-First Pipeline

1. **Research (`lib/research.mjs`)** — Scrapes YouTube Shorts views via Playwright Chrome (or YouTube Data API) deterministically, finds channel outliers (`views >= 3x` median), and uses local Qwen only to filter topic relevance.
2. **Hooks (`agents.mjs`)** — Extracts reusable opening hook templates into `hook-bank.json` and proven topics into `content-map.json`.
3. **Strategy (`agents.mjs`)** — Selects today's topic, angle, and twist using the content map, channel performance, and past flop lessons.
4. **Script (`agents.mjs`)** — Generates an English or Hindi (Devanagari) loop script (`[spoken|SHOWN]` markup supported).
5. **Fact Check (`lib/factcheck.mjs`)** — Searches Wikipedia & DuckDuckGo, fetches real page excerpts, and verifies factual claims strictly against retrieved evidence URLs (never fabricating sources). Up to 2 automatic rewrites on major flags.
6. **Style (`agents.mjs`)** — Rotates `box-world`, `box-world neon`, and `box-world chapters`.
7. **Video Engine (`lib/video/`)** — Synthesizes per-line English/Hindi TTS (`say`), plans vector box-world scenes via Qwen, renders Devanagari-safe HTML/SVG scenes + transparent PNG subtitle overlays, mixes narration + procedural ambient music (`amix` + EBU R128 `loudnorm`), and encodes `9:16` (`1080x1920`) or `16:9` (`1920x1080`) H.264/AAC MP4s.
8. **Frame QA (`lib/video/qa.mjs`)** — Verifies streams, resolution, duration sync, audio dB levels, non-empty scenes, and `blackdetect` checks, plus generates a contact sheet (`review/<ep>.jpg`).
9. **Cover & Caption (`agents.mjs`)** — Generates title, description, tags, pinned comment, and extracts the cover JPG from the selected line's timestamp.
10. **Approval Gate (`lib/telegram.mjs`)** — Sends video/cover to Telegram (Approve / Edit / Reject) with persistent update offset, or uses local approval (`approve` / `reject` / Dashboard).
11. **Publish (`lib/youtube.mjs`)** — Uploads via resumable streaming to YouTube (with language tags, thumbnail, and top-level comment), or outputs a ready-to-upload pack when OAuth isn't connected.
12. **Replies & Analytics (`agents.mjs`)** — Drafts/posts comment replies in your voice and evaluates Day +3 performance (hits queue 3 remix hooks; flops save a testable lesson).

---

## Quick Start (macOS Apple Silicon)

### 1. Prerequisites
- **macOS** with `/usr/bin/say` (English voices e.g. `Samantha`, Hindi voice `Lekha`)
- **Node.js** `v20+`
- **Ollama** installed and running (`http://127.0.0.1:11434`) with `qwen3.5:4b`:
  ```bash
  ollama pull qwen3.5:4b
  ```
- **FFmpeg 9.1+** (`brew install ffmpeg`)
- **Google Chrome** (used by Playwright for research & HTML/SVG frame rendering)

### 2. Install & Verify
```bash
npm install
cp .env.example .env
node agent.mjs health
npm test
```

---

## CLI Commands

| Command | Description |
|---|---|
| `node agent.mjs health` | Check Ollama `qwen3.5:4b`, TTS backends, channels & platform |
| `node agent.mjs channels` | List configured channels, languages & aspect ratios |
| `node agent.mjs status [--channel <id>]` | Show store stats, credentials status & latest run log |
| `node agent.mjs dashboard [port]` | Start the secured local UI at `http://127.0.0.1:4777` |
| `node agent.mjs plan [--channel <id>] [--lang en\|hi]` | Run `research` → `style` only |
| `node agent.mjs run [--channel <id>] [--lang en\|hi] [--aspect 9:16\|16:9]` | Run the full local pipeline |
| `node agent.mjs step <name> [--channel <id>]` | Re-run a single pipeline step |
| `node agent.mjs approve <eNN>` / `reject <eNN>` | Approve or reject an episode locally |
| `node agent.mjs tick [--channel <id>]` | Process approvals/queue, publish, reply & analytics |
| `node agent.mjs queue [list\|enqueue\|process]` | Manage persistent retryable job queue |
| `node agent.mjs schedule [--channel <id>] [--dry-run]` | Install macOS `launchd` plists (`06:00` daily + 30-min tick) |
| `node agent.mjs login [--channel <id>]` | Connect YouTube OAuth for a channel |
| `node agent.mjs telegram-id` | Discover your Telegram chat ID |
