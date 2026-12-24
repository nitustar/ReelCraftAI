import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { DATA, resolveVideoOutputDir } from "../lib/store.mjs";
import { openBrowser } from "../lib/platform.mjs";
import { tokenPathFor } from "../lib/youtube.mjs";
import { approveLocal, rejectLocal, checkApproval } from "../lib/telegram.mjs";
import { createDashboardServer, CSRF_TOKEN, isAllowedMediaPath } from "../lib/dashboard.mjs";

test("openBrowser rejects non-HTTP(S) URLs", () => {
  assert.throws(() => openBrowser("javascript:alert(1)"), /non-HTTP/i);
  assert.throws(() => openBrowser("file:///etc/passwd"), /non-HTTP/i);
});

test("YouTube tokenPathFor isolates per-channel tokens", () => {
  assert.match(tokenPathFor("default"), /data[\\/]youtube-token\.json$/);
  assert.match(tokenPathFor("hindi-tech"), /data[\\/]channels[\\/]hindi-tech[\\/]youtube-token\.json$/);
});

test("Telegram local approve and reject workflows work without token", async () => {
  const ch = "test-tg-" + Date.now();
  const dir = join(DATA, "channels", ch);
  try {
    approveLocal("e99", { channelId: ch });
    assert.equal(await checkApproval("e99", { channelId: ch }), "ok");
    rejectLocal("e99", { channelId: ch });
    assert.equal(await checkApproval("e99", { channelId: ch }), "reject");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Dashboard enforces media path confinement and CSRF/Origin protection on POST routes", async () => {
  const testDir = join(DATA, "test-media-" + Date.now());
  mkdirSync(testDir, { recursive: true });
  const testImg = join(testDir, "ok.png");
  writeFileSync(testImg, "fake-png");

  assert.equal(isAllowedMediaPath(testImg), true);
  assert.equal(isAllowedMediaPath(join(DATA, "..", ".env")), false);
  assert.equal(isAllowedMediaPath("/etc/passwd"), false);

  const customOut = join(DATA, "test-custom-out-" + Date.now());
  const prevOutEnv = process.env.REELCRAFT_OUTPUT_DIR;
  try {
    process.env.REELCRAFT_OUTPUT_DIR = customOut;
    mkdirSync(customOut, { recursive: true });
    const testOutVid = join(resolveVideoOutputDir("default"), "sample.mp4");
    writeFileSync(testOutVid, "fake-mp4");
    assert.equal(isAllowedMediaPath(testOutVid), true);
  } finally {
    if (prevOutEnv !== undefined) process.env.REELCRAFT_OUTPUT_DIR = prevOutEnv;
    else delete process.env.REELCRAFT_OUTPUT_DIR;
    rmSync(customOut, { recursive: true, force: true });
  }

  const srv = createDashboardServer(0);
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const { port } = srv.address();

  try {
    const htmlRes = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes(CSRF_TOKEN));
    assert.equal(/Claude/i.test(html), false, "Dashboard HTML should not retain Claude references");

    const stateRes = await fetch(`http://127.0.0.1:${port}/api/state`);
    assert.equal(stateRes.status, 200);

    // Unauthenticated POST without CSRF token must return 403
    const badPost = await fetch(`http://127.0.0.1:${port}/api/approve?ep=e99`, { method: "POST" });
    assert.equal(badPost.status, 403);

    // Cross-origin POST even with token must return 403
    const badOrigin = await fetch(`http://127.0.0.1:${port}/api/approve?ep=e99`, {
      method: "POST",
      headers: { "X-ReelCraft-Token": CSRF_TOKEN, Origin: "https://evil.example" },
    });
    assert.equal(badOrigin.status, 403);

    // Valid token + invalid episode rejected with 400
    const badEp = await fetch(`http://127.0.0.1:${port}/api/approve?ep=bad`, {
      method: "POST",
      headers: { "X-ReelCraft-Token": CSRF_TOKEN },
    });
    assert.equal(badEp.status, 400);

    // Media traversal blocked with 404
    const badMedia = await fetch(`http://127.0.0.1:${port}/media?p=${encodeURIComponent("/etc/passwd")}`);
    assert.equal(badMedia.status, 404);
  } finally {
    srv.close();
    rmSync(testDir, { recursive: true, force: true });
    if (existsSync(join(DATA, "approvals", "e99.txt"))) rmSync(join(DATA, "approvals", "e99.txt"));
  }
});
