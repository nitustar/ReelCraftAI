import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";

import {
  ROOT,
  DATA,
  cfg,
  listChannels,
  setActiveChannel,
  channelDataDir,
  resolveVideoOutputDir,
  resolveRenderTempDir,
  registerTestChannel,
  unregisterTestChannel,
  hookBank,
  withFileLock,
  readJSON,
  writeJSON,
} from "../lib/store.mjs";
import { createUniqueOutputBundleDir } from "../lib/video/engine.mjs";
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

test("resolveVideoOutputDir preserves macOS layout, defaults Windows to generated-videos, and supports overrides", () => {
  const prevEnv = process.env.REELCRAFT_OUTPUT_DIR;
  delete process.env.REELCRAFT_OUTPUT_DIR;
  try {
    assert.equal(resolveVideoOutputDir("default", { platform: "darwin" }), join(DATA, "out"));
    assert.equal(
      resolveVideoOutputDir("bitsnlogic-hi", { platform: "darwin" }),
      join(DATA, "channels", "bitsnlogic-hi", "out")
    );
    assert.equal(resolveVideoOutputDir("default", { platform: "win32" }), join(ROOT, "generated-videos"));
    assert.equal(
      resolveVideoOutputDir("bitsnlogic-hi", { platform: "win32" }),
      join(ROOT, "generated-videos", "bitsnlogic-hi")
    );

    const customDir = join(tmpdir(), "reelcraft-custom-out");
    process.env.REELCRAFT_OUTPUT_DIR = customDir;
    assert.equal(resolveVideoOutputDir("default", { platform: "win32" }), customDir);
    assert.equal(resolveVideoOutputDir("bitsnlogic-hi", { platform: "darwin" }), join(customDir, "bitsnlogic-hi"));

    registerTestChannel("isolated-out-test", join(tmpdir(), "reelcraft-iso-ch"));
    assert.equal(resolveVideoOutputDir("isolated-out-test", { platform: "win32" }), join(tmpdir(), "reelcraft-iso-ch", "out"));
    assert.equal(resolveRenderTempDir("default"), join(DATA, "tmp-render"));
  } finally {
    unregisterTestChannel("isolated-out-test");
    rmSync(join(tmpdir(), "reelcraft-iso-ch"), { recursive: true, force: true });
    if (prevEnv !== undefined) process.env.REELCRAFT_OUTPUT_DIR = prevEnv;
    else delete process.env.REELCRAFT_OUTPUT_DIR;
  }
});

test("createUniqueOutputBundleDir prevents overwriting existing video output folders", () => {
  const dir = mkdtempSync(join(tmpdir(), "reelcraft-bundle-"));
  try {
    const first = createUniqueOutputBundleDir(dir, "e01-bleed-hole");
    const second = createUniqueOutputBundleDir(dir, "e01-bleed-hole");
    assert.equal(existsSync(first), true);
    assert.equal(existsSync(second), true);
    assert.notEqual(first, second);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
