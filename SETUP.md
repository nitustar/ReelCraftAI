# ReelCraftAI — Local-First Setup Guide (macOS)

## 1. Local AI & Media Dependencies

1. **Install Node.js (`v20+`) and FFmpeg (`9.1+`)**:
   ```bash
   brew install node ffmpeg
   ```
2. **Install Ollama & pull `qwen3.5:4b`**:
   ```bash
   brew install --cask ollama
   ollama serve
   ollama pull qwen3.5:4b
   ```
   > **Note:** Cloud models (`:cloud`) and external cloud LLM APIs are intentionally blocked by `lib/providers/ollama.mjs`. All inference stays on `127.0.0.1:11434`.

3. **Verify macOS English & Hindi TTS voices**:
   ```bash
   say -v '?' | grep -iE "Samantha|Lekha|Rishi"
   ```
   If `Lekha` (`hi_IN`) is not downloaded yet, open **System Settings → Accessibility → Spoken Content → System Voice → Manage Voices** and download Hindi (`Lekha`).

4. **Install Node dependencies & verify health**:
   ```bash
   npm install
   cp .env.example .env
   node agent.mjs health
   ```

---

## 2. Optional Platform Credentials (`.env`)

Never commit `.env`, `data/`, or `youtube-token.json` to Git.

### YouTube (Research API + OAuth Publishing)
1. In [Google Cloud Console](https://console.cloud.google.com), create a project and enable **YouTube Data API v3** and **YouTube Analytics API**.
2. Create an **API Key** → put in `.env` as `YT_API_KEY=...` (optional; browser mode works without a key).
3. Configure **OAuth consent screen** (External, add your Google account as a test user).
4. Create **OAuth client ID → Desktop app** → set `YT_CLIENT_ID` and `YT_CLIENT_SECRET` in `.env`.
5. Run OAuth login for the default channel (or a named channel):
   ```bash
   node agent.mjs login
   node agent.mjs login --channel bitsnlogic-hi
   ```
   For per-channel YouTube or Telegram credentials, you can prefix env vars with the uppercased channel ID (e.g., `BITSNLOGIC_HI_YT_CLIENT_ID`, `BITSNLOGIC_HI_TELEGRAM_BOT_TOKEN`).

### Telegram Approval Bot
1. Message `@BotFather` with `/newbot` and put the token in `.env` as `TELEGRAM_BOT_TOKEN`.
2. Send any message to your bot, then run:
   ```bash
   node agent.mjs telegram-id
   ```
3. Put the returned ID in `.env` as `TELEGRAM_CHAT_ID`.
   Without Telegram, approve locally with `node agent.mjs approve e01` or via the Dashboard (`node agent.mjs dashboard`).

---

## 3. Multi-Language & Multi-Channel Configuration

Edit `config.json`:
- Set top-level `"language": "en"` or `"hi"`, and `"video.aspect": "9:16"` (Shorts) or `"16:9"` (landscape).
- Define additional channels under `"channels": { "<id>": { ... } }`. Each channel gets isolated state under `data/channels/<id>/` (its own runs, hook bank, content map, lessons, OAuth token, Telegram offset, and rendered videos).

Run a specific channel or override language/aspect at runtime:
```bash
node agent.mjs run --channel bitsnlogic-hi --lang hi --aspect 16:9
```

---

## 4. Scheduling on macOS (`launchd`)

Generate and load `~/Library/LaunchAgents/com.reelcraftai.<channel>.daily.plist` (06:00 daily) and `.tick.plist` (every 30 minutes):
```bash
node agent.mjs schedule --dry-run   # preview plist files first
node agent.mjs schedule             # install & load into launchctl
```

---

## 5. Known Platform & Tool Limitations

- **FFmpeg Subtitle Rendering:** Homebrew's `ffmpeg 9.1` binary on macOS is compiled without `libass` or `libfreetype` (`drawtext`). ReelCraftAI solves this cleanly by rendering Devanagari-capable transparent PNG subtitle overlays via Chrome/CoreText (`Kohinoor Devanagari` / `Inter`) and compositing them with FFmpeg `overlay`. UTF-8 `.srt` and `.vtt` sidecar files are also generated for YouTube captions.
- **YouTube Unverified OAuth Projects:** Uploads from an unverified Google Cloud app default to **Private** until your project passes Google's YouTube API Audit.
- **YouTube Pinned Comments:** YouTube Data API v3 supports posting top-level comments (`postTopLevelComment`) but does not expose a "pin comment" flag; pinning a comment remains a 1-click step in YouTube Studio.
- **Additional Platforms:** Non-YouTube targets listed in `publish.platforms` save a ready-to-upload file in `data/out/upload-queue/`.
