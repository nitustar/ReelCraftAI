# Bitsnlogic Content Agent

This is the Instagram content agent from the reel, rebuilt for your YouTube Shorts channel.
It runs every morning by itself. It finds outliers, writes and fact-checks a script, builds
the video with your tech-shorts engine, checks the frames, writes the title, and asks you on
your phone. When you approve, it schedules the upload. It also replies to comments, and three
days later it judges the video and learns from it.

## The flow (same as the reel)

| # | Agent | What it does | Needs |
|---|-------|--------------|-------|
| 1 | Research | Claude opens YouTube in its own Chrome window, reads the Shorts tabs and searches off the screen, and keeps the outliers (views ≥ 3× that channel's normal). It also discovers new channels to watch. Screenshots show up on the dashboard | nothing (Chrome) |
| 2 | Hook | Works out how each outlier starts and saves a reusable hook to `data/hook-bank.json` | – |
| 3 | Strategy | Looks at the content map, lessons and outliers, then picks today's topic (proven but not made yet) | – |
| 4 | Script | Writes a 12-16 line loop script around a hook that already won, following your production guide | – |
| 5 | Fact check | Web-searches every claim. A major flag sends the script back for a rewrite (up to 2 times) | – |
| 6 | Style | Rotates box-world, neon and chapters so the analytics can compare looks | – |
| 7 | Video | Claude Code builds `eNN` in tech-shorts: voice, music, scenes, contact sheet | – |
| 8 | Frame check | A fresh Claude looks at the contact sheet, fixes broken scenes, then renders the MP4 | – |
| 9 | Cover + caption | Title, description, tags, pinned comment, and a cover still taken from the best line | – |
| 10 | Approval | Sends you the video on Telegram with Approve / Edit. If you reply with an edit, it applies the edit and re-renders | Telegram (optional) |
| 11 | Publish | Uploads to YouTube scheduled for `postTime`. YouTube makes it public at that time | YouTube login |
| 12 | Reply | Drafts (or posts) replies in your voice. A comment with the keyword gets the guide link | YouTube login |
| 13 | Analytics | Checks each video after 3 days: views, shares, likes, subs gained, compared with your normal | YouTube login |
| 14 | Lesson / Remix | A hit gets 3 new hooks and is queued for a remake. A flop gets one lesson in `data/lessons.json`, which every later script must obey | – |

## Setup (about 20 minutes, one time)

1. **Claude + browser**: nothing to do. The research agent uses your installed Google Chrome through Playwright (`npm install` already done). The agents use the Claude Code CLI you're already signed in to.
2. **YouTube**: go to https://console.cloud.google.com, create a project, then:
   - enable **YouTube Data API v3** and **YouTube Analytics API**
   - Credentials → **API key**, which goes into `.env` as `YT_API_KEY`
   - OAuth consent screen: External, add yourself as a **test user**
   - Credentials → **OAuth client ID → Desktop app**, which gives `YT_CLIENT_ID` and `YT_CLIENT_SECRET`
   - then run `node agent.mjs login` and sign in with the Bitsnlogic account
3. **Telegram (optional)**: message @BotFather, send `/newbot`, and put the token in `.env`.
   Send your bot any message, then run `node agent.mjs telegram-id` and put the ID in `.env`.
   Without Telegram, approve with `node agent.mjs approve e41`.
4. **Niche channels (optional)**: `config.json` → `research.channels` for channels it should always check, and `research.searches` for what it searches. Channels it discovers go into `data/discovered-channels.json`. Set `"keep": false` on one to drop it. Set `research.showBrowser: true` to watch it browse.
5. **Schedule**: `node agent.mjs schedule` adds two Windows tasks: the daily run at 06:00 and a tick every 30 minutes. The PC has to be on (or asleep with wake timers allowed).

## Commands

```
node agent.mjs dashboard     live node-graph view at http://127.0.0.1:4777 (click any node)
node agent.mjs status        what's connected, last run log
node agent.mjs plan          research → fact-checked script only (cheap, ~$0.20)
node agent.mjs run           full pipeline (resumes if a step failed)
node agent.mjs step video    re-run one agent on today's run
node agent.mjs approve e41   approve without Telegram
node agent.mjs tick          publish if approved + replies + analytics
```

All state lives in `data/`: the hook bank, content map, lessons, posted list, one file per daily run, and reply drafts.
All prompts are in `prompts/*.md`, so you can edit them without touching code.

## Important limits (read before relying on it)

- **YouTube API uploads from an unverified Google project are locked to Private.** Until your
  project passes Google's API audit (a free form, takes a few weeks), the agent can upload, but
  you have to switch each video to Public or Scheduled in Studio yourself. Request the audit at
  https://support.google.com/youtube/contact/yt_api_form
- **Instagram Reels** need an Instagram Business/Creator account linked to a Facebook Page, plus
  a Meta app (Graph API `content_publish`). Instagram also needs the video at a public URL.
  This isn't built yet.
- **TikTok** Content Posting API: until the app passes TikTok's audit, posts are private only. This isn't built yet.
- **YouTube has no DMs**, so "DM the guide to everyone who comments" becomes a reply that contains the guide link.
- The video agent takes about 20-40 minutes and uses the most Claude usage (Opus). The text agents use Sonnet and cost cents.
- Replies are **drafted, not posted**, until you set `reply.autoPost: true`.
