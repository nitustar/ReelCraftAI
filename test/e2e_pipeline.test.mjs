import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import * as A from "../agents.mjs";
import * as tg from "../lib/telegram.mjs";
import { costSoFar } from "../lib/llm.mjs";
import {
  registerTestChannel,
  unregisterTestChannel,
  setActiveChannel,
  runState,
  contentMap,
  hookBank,
  posted,
} from "../lib/store.mjs";

test("Full local E2E pipeline: hooks -> strategy -> script -> factcheck -> style -> video -> framecheck -> cover -> approval -> publish", async () => {
  const dir = mkdtempSync(join(tmpdir(), "reelcraft-e2e-"));
  const ch = "e2e-test";
  // Ensure Telegram env vars don't fire real messages during automated E2E test
  const prevTgToken = process.env.TELEGRAM_BOT_TOKEN;
  const prevTgChat = process.env.TELEGRAM_CHAT_ID;
  delete process.env.TELEGRAM_BOT_TOKEN;
  delete process.env.TELEGRAM_CHAT_ID;

  registerTestChannel(ch, dir, {
    channel: "ReelCraft E2E",
    language: "en",
    script: { targetSeconds: 20, minWords: 45, maxWords: 85, maxRewrites: 2 },
    video: { aspect: "9:16", ttsProvider: "say", voice: { en: "Samantha", hi: "Lekha" }, maxFixRounds: 1 },
    publish: { platforms: ["youtube"], postTime: "19:00", requireApproval: true, madeForKids: false },
  });
  setActiveChannel(ch);

  try {
    const s = runState("2026-12-03-e2e", ch);
    // Provide a well-documented proven topic in the isolated test channel's content map
    contentMap.set(
      [{ topic: "How airplane window bleed holes equalize cabin pressure", status: "proven", proof: "9.0x outlier" }],
      ch
    );

    // Seed synthetic scraped outliers (skipping live YouTube scrape in automated test)
    s.outliers = [
      {
        title: "Why airplane windows have a tiny bleed hole",
        channel: "@techfacts",
        views: 900000,
        channelNormal: 100000,
        multiple: 9.0,
      },
    ];

    await A.hooks(s);
    assert.ok(hookBank.get(ch).length >= 1);

    await A.strategy(s);
    assert.ok(s.topic?.topic);

    await A.script(s);
    assert.ok(Array.isArray(s.script?.lines) && s.script.lines.length >= 3);

    // Factcheck against live Wikipedia/DuckDuckGo + Qwen (with retry/rewrite if Qwen flags a claim)
    await A.factcheck(s);
    assert.ok(s.factcheck?.sources?.length >= 1);
    assert.equal(s.factcheck.flags.some((f) => f.severity === "major"), false);

    A.style(s);
    assert.ok(s.style?.name);

    await A.video(s);
    assert.equal(existsSync(s.videoFile), true);
    assert.equal(existsSync(s.srtFile), true);
    assert.equal(existsSync(s.sheetFile), true);

    await A.framecheck(s);
    assert.equal(s.qa?.pass, true);
    assert.equal(s.frameChecked, true);

    await A.cover(s);
    assert.ok(s.meta?.title);
    assert.equal(existsSync(s.coverFile), true);

    // Approval gate: must block publish until approved
    await A.approval(s);
    assert.notEqual(s.approved, true);
    await assert.rejects(() => A.publish(s), /without explicit creator approval/i);

    // Approve locally, then re-check approval and publish hand-upload pack
    tg.approveLocal(s.episode, { channelId: ch });
    await A.approval(s);
    assert.equal(s.approved, true);

    await A.publish(s);
    assert.equal(existsSync(s.manualUpload), true);
    const metaTxt = s.manualUpload.replace(/\.mp4$/, ".txt");
    assert.equal(existsSync(metaTxt), true);
    assert.match(readFileSync(metaTxt, "utf8"), /TITLE/);
    assert.equal(posted.get(ch).length, 1);
    assert.equal(costSoFar(), 0);
  } finally {
    if (prevTgToken) process.env.TELEGRAM_BOT_TOKEN = prevTgToken;
    if (prevTgChat) process.env.TELEGRAM_CHAT_ID = prevTgChat;
    unregisterTestChannel(ch);
    rmSync(dir, { recursive: true, force: true });
  }
});
