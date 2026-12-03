<div align="center">

![Bitsnlogic Content Agent](assets/banner.svg)

<br/>

[![Typing SVG](https://readme-typing-svg.demolab.com?font=Fira+Code&weight=600&size=18&duration=3000&pause=1000&color=38BDF8&center=true&vCenter=true&width=720&lines=Research+Outliers+%E2%86%92+Extract+Hooks+%E2%86%92+Write+%26+Fact-Check+Script;Build+Video+%E2%86%92+Inspect+Frames+%E2%86%92+Approve+on+Telegram;Schedule+YouTube+Shorts+%E2%86%92+Reply+%E2%86%92+Learn+from+Analytics)](https://git.io/typing-svg)

<br/>

![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?style=for-the-badge&logo=node.js&logoColor=white)
![Claude Code](https://img.shields.io/badge/Claude_Code-Headless_CLI-6366F1?style=for-the-badge&logo=anthropic&logoColor=white)
![Playwright MCP](https://img.shields.io/badge/Playwright-MCP_Browser-2EAD33?style=for-the-badge&logo=playwright&logoColor=white)
![YouTube API](https://img.shields.io/badge/YouTube-Data_%26_Analytics_API-FF0000?style=for-the-badge&logo=youtube&logoColor=white)
![Telegram](https://img.shields.io/badge/Telegram-Approval_Bot-26A5E4?style=for-the-badge&logo=telegram&logoColor=white)

</div>

---

## Overview

**Bitsnlogic Content Agent** is an end-to-end, autonomous YouTube Shorts / Reel creation pipeline.
Every morning it finds viral outlier Shorts in your niche, extracts winning hooks, picks a proven topic, writes and fact-checks a loop script, renders and visually inspects the video via a companion `tech-shorts` engine, sends it to your phone for one-tap approval, schedules the YouTube upload, drafts/posts comment replies, and evaluates performance 3 days later to continuously improve future videos.

> **Full Setup Manual:** See [`WORKFLOW_SETUP_GUIDE.pdf`](WORKFLOW_SETUP_GUIDE.pdf) or [`SETUP.md`](SETUP.md) for step-by-step instructions.

---

## Entire Workflow Diagram

```mermaid
flowchart TD
    Start(["Daily Trigger (06:00) or node agent.mjs run"]) --> R1

    subgraph Discovery ["1. Research & Strategy"]
        R1["1. Research Agent<br/>Browser (Chrome MCP) or YouTube Data API<br/>Finds outliers >= 3x channel median"]
        R2["2. Hook Agent<br/>Extracts opening hooks into data/hook-bank.json"]
        R3["3. Strategy Agent<br/>Reviews content-map, lessons & outliers<br/>Picks today's unmade topic"]
        R1 --> R2 --> R3
    end

    subgraph Writing ["2. Script & Verification"]
        S1["4. Script Agent<br/>Writes 12-16 line loop script (170-210 words)"]
        S2["5. Fact Check Agent<br/>Web-searches every factual claim"]
        S3{"Major flag?"}
        S1 --> S2 --> S3
        S3 -- "Yes (up to 2 rewrites)" --> S1
        S3 -- "No / Passed" --> ST["6. Style Agent<br/>Rotates box-world / neon / chapters"]
    end

    R3 --> S1

    subgraph Production ["3. Video Production & QA"]
        V1["7. Video Agent<br/>Builds episode in ../tech-shorts<br/>Voice, music, scenes, contact sheet"]
        V2["8. Frame Check Agent<br/>Fresh Claude inspects contact sheet<br/>Fixes broken scenes & renders MP4"]
        V3["9. Cover & Caption Agent<br/>Generates title, description, tags,<br/>pinned comment & cover frame"]
        V1 --> V2 --> V3
    end

    ST --> V1

    subgraph Gate ["4. Human Approval & Publish"]
        A1["10. Approval Agent<br/>Sends video/cover to Telegram<br/>(or local data/approvals/)"]
        A2{"Creator Decision"}
        A3["Apply Edit & Re-render MP4"]
        P1["11. Publish Agent<br/>Uploads & schedules on YouTube<br/>at configured postTime"]
        A1 --> A2
        A2 -- "Edit requested" --> A3 --> A1
        A2 -- "Approved (ok)" --> P1
    end

    V3 --> A1

    subgraph Feedback ["5. Post-Publish Loop (30-min Tick)"]
        T1["12. Reply Agent<br/>Drafts/posts replies in your voice<br/>Keyword comments get guide link"]
        T2["13. Analytics Agent (Day +3)<br/>Compares views, likes, shares, subs<br/>against channel normal"]
        T3{"Performance?"}
        T4["14a. Remix Agent (Hit >= 3x)<br/>Generates 3 new hooks & queues remake"]
        T5["14b. Lesson Agent (Flop <= 0.5x)<br/>Saves rule to data/lessons.json"]
        P1 --> T1
        P1 --> T2 --> T3
        T3 -- "Hit" --> T4 --> R3
        T3 -- "Flop" --> T5 --> R3
    end
```

---

## Pipeline Stages

| # | Agent | What It Does | Requirement |
|---|-------|--------------|-------------|
| 1 | **Research** | Opens YouTube in Chrome via Playwright MCP (or uses `YT_API_KEY`) to find Shorts outliers (`views >= 3x` channel normal) and discover new channels. | Chrome (or `YT_API_KEY`) |
| 2 | **Hooks** | Breaks down how each outlier opens and saves reusable hooks to `data/hook-bank.json`. | Claude Code CLI |
| 3 | **Strategy** | Inspects `data/content-map.json`, `data/lessons.json`, and outliers to pick today's topic. | Claude Code CLI |
| 4 | **Script** | Writes a 12–16 line loop script (170–210 words) around a proven hook. | Claude Code CLI |
| 5 | **Fact Check** | Web-searches every claim; major issues send the script back for up to 2 rewrites. | Claude Code CLI |
| 6 | **Style** | Rotates `box-world`, `box-world neon`, and `box-world chapters` for A/B analytics. | `config.json` |
| 7 | **Video** | Invokes Claude Code in `../tech-shorts` to generate voice, music, scenes, and a contact sheet. | `../tech-shorts` |
| 8 | **Frame Check** | Uses a fresh Claude session to inspect the contact sheet, repair broken scenes, and render the MP4. | `../tech-shorts` |
| 9 | **Cover & Caption** | Creates the title, description, tags, pinned comment, and extracts a cover image. | Claude Code CLI |
| 10 | **Approval** | Sends the video/cover to Telegram with **Approve / Edit** buttons (falls back to `data/approvals/<ep>.txt`). | Telegram (optional) |
| 11 | **Publish** | Uploads the Short to YouTube scheduled for `publish.postTime`. | YouTube OAuth |
| 12 | **Reply** | Drafts (or auto-posts) comment replies in your voice; keyword comments receive your `guideLink`. | YouTube OAuth |
| 13 | **Analytics** | Evaluates views, likes, shares, and subs gained 3 days after posting vs. your channel average. | YouTube OAuth |
| 14 | **Lesson / Remix** | Hits (`>= 3x`) generate 3 remix hooks; flops (`<= 0.5x`) write a rule to `data/lessons.json` for future runs. | Claude Code CLI |

---

## Quick Start

### 1. Prerequisites
- **Node.js** `v18+` (`v22` recommended)
- **Claude Code CLI** (`claude` installed and signed in — uses your Claude plan, no Anthropic API key needed)
- **Google Chrome** (used by `@playwright/mcp` for browser research)
- **Companion Video Engine** (`../tech-shorts`, configurable via `video.project` in `config.json`)

### 2. Install & Configure
```bash
git clone https://github.com/Amanshakya-code/BitsLogicReelAutomation.git
cd BitsLogicReelAutomation
npm install
copy .env.example .env
```

Edit `.env` with your optional credentials (never commit `.env` or `data/`):
- **YouTube (`YT_API_KEY`, `YT_CLIENT_ID`, `YT_CLIENT_SECRET`):** Create a project in [Google Cloud Console](https://console.cloud.google.com), enable **YouTube Data API v3** and **YouTube Analytics API**, add yourself as an OAuth test user, and run:
  ```bash
  node agent.mjs login
  ```
- **Telegram (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`):** Create a bot with `@BotFather`, send it a message, and run:
  ```bash
  node agent.mjs telegram-id
  ```

---

## CLI Commands

| Command | Description |
|---------|-------------|
| `node agent.mjs dashboard` | Launch the live node-graph dashboard at `http://127.0.0.1:4777` |
| `node agent.mjs status` | Check connected keys, OAuth/Telegram status, and last run log |
| `node agent.mjs plan` | Run `research` → `style` only (no video render; fast & cheap test) |
| `node agent.mjs run` | Run the full pipeline (automatically resumes if interrupted) |
| `node agent.mjs step <name>` | Re-run a single stage (`research`, `script`, `video`, `framecheck`, `cover`, `publish`, etc.) |
| `node agent.mjs approve <eNN>` | Approve an episode locally without Telegram |
| `node agent.mjs tick` | Publish approved videos, process replies, and run 3-day analytics |
| `node agent.mjs schedule` | Register Windows Task Scheduler jobs (`06:00` daily run + 30-min `tick`) |

---

## Project Structure

```text
├── agent.mjs                  # CLI entry point & pipeline runner
├── agents.mjs                 # Implementations for all 14 workflow agents
├── config.json                # Channel, research, style, video & publish settings
├── .env.example               # Environment variable template
├── WORKFLOW_SETUP_GUIDE.pdf   # Detailed PDF setup manual
├── SETUP.md                   # Quick markdown setup reference
├── assets/
│   └── banner.svg             # Animated pipeline header SVG
├── lib/
│   ├── dashboard.html         # Live node-graph UI
│   ├── dashboard.mjs          # Local dashboard HTTP server (port 4777)
│   ├── llm.mjs                # Headless Claude Code CLI wrapper
│   ├── store.mjs              # JSON state store (data/runs, hook-bank, lessons, etc.)
│   ├── telegram.mjs           # Telegram Bot approval & edit handler
│   └── youtube.mjs            # YouTube Data API v3, OAuth & Analytics client
└── prompts/                   # Editable markdown prompts for each agent
    ├── caption.md
    ├── factcheck.md
    ├── hooks.md
    ├── lesson.md
    ├── remix.md
    ├── reply.md
    ├── research.md
    ├── script.md
    └── strategy.md
```

---

## Important Limitations

- **Unverified Google Cloud Projects:** YouTube API uploads from an unverified project are locked to **Private** until you pass Google's free [YouTube API Audit](https://support.google.com/youtube/contact/yt_api_form). Until then, flip uploaded videos to Public/Scheduled manually in YouTube Studio.
- **Platforms:** YouTube Shorts is supported; Instagram Reels and TikTok publishing are not yet implemented.
- **No YouTube DMs:** Keyword triggers (e.g., `AGENT`) reply publicly with your configured `guideLink`.
- **Reply Safety:** `reply.autoPost` defaults to `false` (replies are drafted to `data/reply-drafts.json`).
