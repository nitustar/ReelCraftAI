import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";

import {
  DATA,
  cfg,
  listChannels,
  setActiveChannel,
  channelDataDir,
  hookBank,
  withFileLock,
  readJSON,
  writeJSON,
} from "../lib/store.mjs";
import { enqueueJob, claimNextJob, failJob, completeJob, listJobs } from "../lib/queue.mjs";
import { installSchedule, buildLaunchdPlist } from "../lib/schedule.mjs";
import { redactSecrets } from "../lib/logger.mjs";

test("redactSecrets masks environment tokens and secrets", () => {
  process.env.TEST_DUMMY_SECRET_TOKEN = "super_secret_token_987654";
  try {
    const out = redactSecrets("Failed with token super_secret_token_987654 in header");
    assert.equal(out.includes("super_secret_token_987654"), false);
    assert.match(out, /\[REDACTED:TEST_DUMMY_SECRET_TOKEN\]/);
  } finally {
    delete process.env.TEST_DUMMY_SECRET_TOKEN;
  }
});

test("withFileLock serializes concurrent updates without lost writes", async () => {
  const target = join(DATA, "test-lock-counter-" + Date.now() + ".json");
  writeJSON(target, { count: 0 });
  try {
    await Promise.all(
      Array.from({ length: 8 }, () =>
        withFileLock("test-counter", async () => {
          const cur = readJSON(target, { count: 0 });
          await new Promise((r) => setTimeout(r, 15));
          writeJSON(target, { count: cur.count + 1 });
        })
      )
    );
    assert.equal(readJSON(target, {}).count, 8);
  } finally {
    rmSync(target, { force: true });
  }
});

test("Multi-channel config and state directories are isolated", () => {
  const chs = listChannels();
  assert.ok(chs.includes("default"));
  assert.ok(chs.includes("bitsnlogic-hi"));

  const hiCfg = cfg("bitsnlogic-hi");
  assert.equal(hiCfg.language, "hi");
  assert.equal(hiCfg.video.voice.hi, "Lekha");

  const tempCh = "test-ch-" + Date.now();
  try {
    setActiveChannel(tempCh);
    hookBank.set([{ hook: "Test Hindi hook", type: "Question" }], tempCh);
    assert.equal(existsSync(join(channelDataDir(tempCh), "hook-bank.json")), true);
    assert.equal(hookBank.get(tempCh).length, 1);
  } finally {
    setActiveChannel("default");
    rmSync(channelDataDir(tempCh), { recursive: true, force: true });
  }
});

test("Job queue handles claim, backoff retry, dead-letter fail, and completion", async () => {
  const ch = "test-queue-" + Date.now();
  try {
    const j1 = await enqueueJob({ type: "plan", channelId: ch, maxAttempts: 2 });
    const j2 = await enqueueJob({ type: "run", channelId: ch, maxAttempts: 2 });

    const c1 = await claimNextJob(ch);
    assert.equal(c1.id, j1.id);
    assert.equal(c1.status, "running");

    const f1 = await failJob(j1.id, new Error("transient"), { channelId: ch, baseBackoffMs: 0 });
    assert.equal(f1.status, "pending");
    assert.equal(f1.attempts, 1);

    const c1Again = await claimNextJob(ch);
    assert.equal(c1Again.id, j1.id);
    const f1Dead = await failJob(j1.id, new Error("permanent"), { channelId: ch, baseBackoffMs: 0 });
    assert.equal(f1Dead.status, "failed");

    const c2 = await claimNextJob(ch);
    assert.equal(c2.id, j2.id);
    await completeJob(j2.id, ch);

    const all = await listJobs(ch);
    assert.equal(all.find((x) => x.id === j1.id).status, "failed");
    assert.equal(all.find((x) => x.id === j2.id).status, "done");
  } finally {
    rmSync(channelDataDir(ch), { recursive: true, force: true });
  }
});

test("macOS launchd plist generation creates valid daily and tick schedules", () => {
  const dir = mkdtempSync(join(tmpdir(), "reelcraft-sched-"));
  try {
    const res = installSchedule({ channelId: "bitsnlogic-hi", launchAgentsDir: dir, dryRun: true });
    assert.equal(res.platform, process.platform);
    if (process.platform === "darwin") {
      assert.equal(res.files.length, 2);
      const dailyXml = readFileSync(res.files[0], "utf8");
      assert.match(dailyXml, /com\.reelcraftai\.bitsnlogic-hi\.daily/);
      assert.match(dailyXml, /--channel/);
      assert.match(dailyXml, /bitsnlogic-hi/);
    }
    const samplePlist = buildLaunchdPlist({
      label: "com.reelcraftai.test",
      programArgs: ["/usr/local/bin/node", "/app/agent.mjs", "tick"],
      workingDir: "/app",
      logPath: "/app/data/agent.log",
      startIntervalSec: 1800,
    });
    assert.match(samplePlist, /<integer>1800<\/integer>/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI channels and status commands work for default and Hindi channels", () => {
  const out = execFileSync(process.execPath, ["agent.mjs", "channels"], { encoding: "utf8" });
  assert.match(out, /default:/);
  assert.match(out, /bitsnlogic-hi:/);

  const st = execFileSync(process.execPath, ["agent.mjs", "status", "--channel", "bitsnlogic-hi"], { encoding: "utf8" });
  assert.match(st, /Channel: bitsnlogic-hi/);
  assert.match(st, /Lang: hi/);
});
