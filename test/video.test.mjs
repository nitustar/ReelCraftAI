import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import {
  parseLineMarkup,
  resolveVoice,
  resolveTtsProvider,
  availableTtsBackends,
  isKokoroReady,
  synthesizeScript,
} from "../lib/video/tts.mjs";
import { buildSrt, buildVtt } from "../lib/video/subtitles.mjs";
import { buildEpisodeVideo, resolveDimensions } from "../lib/video/engine.mjs";
import { runVideoQA } from "../lib/video/qa.mjs";

test("TTS markup parser separates spoken phonetics from displayed captions", () => {
  const p = parseLineMarkup("Your [G P S|GPS] chip started in [nineteen seventy eight|1978].");
  assert.equal(p.spoken, "Your G P S chip started in nineteen seventy eight.");
  assert.equal(p.shown, "Your GPS chip started in 1978.");
});

test("resolveVoice selects platform-appropriate voices and TTS backends", () => {
  const backends = availableTtsBackends();
  if (process.platform === "darwin") {
    assert.ok(backends.includes("say"));
    const enVoice = resolveVoice({ language: "en" });
    const hiVoice = resolveVoice({ language: "hi" });
    assert.ok(enVoice.length > 0);
    assert.equal(hiVoice, "Lekha");
  } else if (process.platform === "win32") {
    assert.equal(backends.includes("say"), false);
    if (isKokoroReady()) {
      assert.ok(backends.includes("kokoro"));
      assert.equal(resolveTtsProvider("say"), "kokoro");
      assert.equal(resolveTtsProvider("auto"), "kokoro");
      assert.equal(resolveVoice({ language: "en", profile: "narrator" }), "am_michael");
      assert.equal(resolveVoice({ language: "hi", profile: "narrator" }), "hm_omega");
      assert.equal(resolveVoice({ language: "hi", profile: "girl" }), "hf_alpha");
    } else {
      assert.ok(backends.includes("sapi"));
      const enVoice = resolveVoice({ language: "en" });
      assert.ok(enVoice && enVoice.length > 0);
    }
  }
});

test("synthesizeScript generates 48kHz narration WAV via active local TTS backend", async (t) => {
  if (process.platform !== "win32" && process.platform !== "darwin") {
    t.skip("Only runs on win32 or darwin native TTS");
    return;
  }
  const outDir = mkdtempSync(join(tmpdir(), "reelcraft-tts-only-"));
  try {
    const res = await synthesizeScript(
      [
        "Notice that tiny hole at the bottom of your plane window?",
        "Your [G P S|GPS] chip works quietly in the background.",
      ],
      outDir,
      { language: "en", provider: "auto" }
    );
    const expectedProvider =
      process.platform === "darwin" ? "say" : isKokoroReady() ? "kokoro" : "sapi";
    assert.equal(res.provider, expectedProvider);
    assert.equal(existsSync(res.narrationWav), true);
    assert.ok(res.totalDuration > 0.5);
    assert.equal(res.lines.length, 2);
    assert.equal(res.lines[1].shown, "Your GPS chip works quietly in the background.");
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("buildSrt and buildVtt preserve UTF-8 Devanagari text and timestamps", () => {
  const timings = [
    { start: 0, end: 2.35, shown: "हवाई जहाज़ की खिड़की में छोटा छेद क्यों होता है?" },
    { start: 2.35, end: 5.1, shown: "यह केबिन का दबाव संतुलित रखता है।" },
  ];
  const srt = buildSrt(timings);
  const vtt = buildVtt(timings);
  assert.match(srt, /00:00:00,000 --> 00:00:02,350/);
  assert.match(srt, /हवाई जहाज़/);
  assert.match(vtt, /^WEBVTT/);
  assert.match(vtt, /संतुलित/);
});

test("resolveDimensions returns 9:16 (1080x1920) and 16:9 (1920x1080)", () => {
  assert.deepEqual(resolveDimensions("9:16"), { width: 1080, height: 1920, label: "shorts" });
  assert.deepEqual(resolveDimensions("16:9"), { width: 1920, height: 1080, label: "landscape" });
});

test("End-to-end 9:16 English Shorts video build + QA passes", async () => {
  const outRoot = mkdtempSync(join(tmpdir(), "reelcraft-vid-en-"));
  try {
    const res = await buildEpisodeVideo({
      episode: "e91",
      slug: "bleed-hole",
      title: "Why Airplane Windows Have Tiny Holes",
      lines: [
        "Notice that tiny hole at the bottom of your plane window?",
        "It keeps the outer glass from cracking at [thirty five thousand|35,000] feet.",
        "Without that bleed hole, cabin pressure would shatter the inner pane first.",
      ],
      outRoot,
      language: "en",
      aspect: "9:16",
      styleFlags: { neon: true, chapters: true, progress: true },
      useLLMVisuals: false,
      fps: 24,
    });

    assert.equal(existsSync(res.videoFile), true);
    assert.equal(existsSync(res.coverFile), true);
    assert.equal(existsSync(res.sheetFile), true);
    assert.equal(existsSync(res.srtPath), true);
    assert.equal(existsSync(res.vttPath), true);

    const qa = await runVideoQA({
      videoFile: res.videoFile,
      sheetFile: res.sheetFile,
      scenePaths: res.scenePaths,
      specs: res.specs,
      expectedWidth: 1080,
      expectedHeight: 1920,
      expectedDuration: res.duration,
      useLLM: false,
    });

    assert.equal(qa.pass, true, `QA issues: ${qa.issues.join("; ")}`);
    assert.equal(qa.probe.videoCodec, "h264");
    assert.equal(qa.probe.audioCodec, "aac");
    assert.equal(qa.probe.width, 1080);
    assert.equal(qa.probe.height, 1920);
  } finally {
    rmSync(outRoot, { recursive: true, force: true });
  }
});

test("End-to-end 16:9 Hindi Devanagari video build + QA passes", async () => {
  const outRoot = mkdtempSync(join(tmpdir(), "reelcraft-vid-hi-"));
  try {
    const res = await buildEpisodeVideo({
      episode: "e92",
      slug: "airplane-hole-hi",
      title: "हवाई जहाज़ की खिड़की का छेद",
      lines: [
        "हवाई जहाज़ की खिड़की के नीचे यह छोटा छेद क्यों होता है?",
        "यह केबिन के दबाव को सुरक्षित रूप से संतुलित रखता है।",
      ],
      outRoot,
      language: "hi",
      aspect: "16:9",
      styleFlags: { progress: true },
      useLLMVisuals: false,
      fps: 24,
    });

    assert.equal(existsSync(res.videoFile), true);
    assert.match(readFileSync(res.srtPath, "utf8"), /हवाई जहाज़/);
    assert.equal(res.voice, process.platform === "darwin" ? "Lekha" : "hm_omega");

    const qa = await runVideoQA({
      videoFile: res.videoFile,
      sheetFile: res.sheetFile,
      scenePaths: res.scenePaths,
      specs: res.specs,
      expectedWidth: 1920,
      expectedHeight: 1080,
      expectedDuration: res.duration,
      useLLM: false,
    });

    assert.equal(qa.pass, true, `QA issues: ${qa.issues.join("; ")}`);
    assert.equal(qa.probe.width, 1920);
    assert.equal(qa.probe.height, 1080);
  } finally {
    rmSync(outRoot, { recursive: true, force: true });
  }
});
