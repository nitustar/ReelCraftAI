// Self-contained FFmpeg 9.1 video composition engine.
// Supports 9:16 vertical Shorts (1080x1920) and 16:9 horizontal long-form (1920x1080),
// procedural ambient audio mixing, EBU R128 loudness normalization, burned PNG subtitles,
// cover frame extraction, and contact sheet generation.

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolveBinary, toFfmpegConcatPath } from "../platform.mjs";
import { synthesizeScript, probeDuration } from "./tts.mjs";
import { writeSubtitleFiles, renderSubtitleOverlays } from "./subtitles.mjs";
import { planSceneSpecs, renderSceneAssets } from "./assets.mjs";

export const FORMAT_PRESETS = {
  "9:16": { width: 1080, height: 1920, label: "shorts" },
  "16:9": { width: 1920, height: 1080, label: "landscape" },
};

export function resolveDimensions(aspect = "9:16") {
  return FORMAT_PRESETS[aspect] || FORMAT_PRESETS["9:16"];
}

/**
 * Generate a subtle procedural ambient music bed using FFmpeg aevalsrc (copyright-free, offline).
 */
export function generateAmbientBed(outWav, durationSec, { seed = 1 } = {}) {
  const baseFreq = 110 + (Math.abs(seed) % 5) * 18;
  const fifth = (baseFreq * 1.5).toFixed(2);
  const octave = (baseFreq * 2).toFixed(2);
  const expr = `0.35*sin(2*PI*${baseFreq}*t)+0.25*sin(2*PI*${fifth}*t)+0.15*sin(2*PI*${octave}*t)*(0.6+0.4*sin(2*PI*0.25*t))`;
  const dur = Math.max(1, Number(durationSec) || 5).toFixed(3);

  execFileSync(
    resolveBinary("ffmpeg"),
    [
      "-y",
      "-f",
      "lavfi",
      "-i",
      `aevalsrc=${expr}:s=48000:c=stereo:d=${dur}`,
      "-af",
      `lowpass=f=650,afade=t=in:st=0:d=0.6,afade=t=out:st=${Math.max(0, dur - 0.8).toFixed(3)}:d=0.8`,
      "-c:a",
      "pcm_s16le",
      outWav,
    ],
    { stdio: "ignore" }
  );
  return outWav;
}

/**
 * Mix narration + ambient bed with EBU R128 loudness normalization.
 */
export function mixAudioTracks(narrationWav, ambientWav, outWav, { musicVolume = 0.09 } = {}) {
  execFileSync(
    resolveBinary("ffmpeg"),
    [
      "-y",
      "-i",
      narrationWav,
      "-i",
      ambientWav,
      "-filter_complex",
      `[1:a]volume=${musicVolume}[bg];[0:a][bg]amix=inputs=2:duration=first:dropout_transition=1,loudnorm=I=-14:TP=-1.5:LRA=11[out]`,
      "-map",
      "[out]",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-c:a",
      "pcm_s16le",
      outWav,
    ],
    { stdio: "ignore" }
  );
  return outWav;
}

/**
 * Render each scene clip by combining scene PNG + transparent subtitle PNG overlay
 * with subtle motion zoom and encoding to normalized H.264 segment MP4s, then concat + mux audio.
 */
export function composeVideo({
  scenePaths,
  subtitlePaths,
  lineTimings,
  mixedAudioWav,
  outMp4,
  width = 1080,
  height = 1920,
  fps = 30,
  workDir,
}) {
  mkdirSync(workDir, { recursive: true });
  const segDir = join(workDir, "segments");
  mkdirSync(segDir, { recursive: true });
  const segmentPaths = [];

  for (let i = 0; i < lineTimings.length; i++) {
    const dur = Math.max(0.4, lineTimings[i].duration);
    const frames = Math.max(12, Math.round(dur * fps));
    const segPath = join(segDir, `seg-${String(i).padStart(2, "0")}.mp4`);

    // Gentle zoom-in from 1.00 to 1.04 over the scene duration, then overlay crisp subtitle PNG
    const zoomExpr = `min(zoom+0.0005,1.05)`;
    const filter = [
      `[0:v]scale=${width * 2}:${height * 2},zoompan=z='${zoomExpr}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${width}x${height}:fps=${fps}[bg]`,
      `[1:v]scale=${width}:${height}[sub]`,
      `[bg][sub]overlay=0:0:format=auto,format=yuv420p[v]`,
    ].join(";");

    execFileSync(
      resolveBinary("ffmpeg"),
      [
        "-y",
        "-loop",
        "1",
        "-i",
        scenePaths[i],
        "-loop",
        "1",
        "-i",
        subtitlePaths[i],
        "-t",
        dur.toFixed(3),
        "-filter_complex",
        filter,
        "-map",
        "[v]",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-pix_fmt",
        "yuv420p",
        "-r",
        String(fps),
        "-an",
        segPath,
      ],
      { stdio: "ignore" }
    );
    segmentPaths.push(segPath);
  }

  const concatList = join(segDir, "segments.txt");
  writeFileSync(
    concatList,
    segmentPaths.map((p) => `file '${toFfmpegConcatPath(p)}'`).join("\n"),
    "utf8"
  );

  execFileSync(
    resolveBinary("ffmpeg"),
    [
      "-y",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      concatList,
      "-i",
      mixedAudioWav,
      "-c:v",
      "copy",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-movflags",
      "+faststart",
      "-shortest",
      outMp4,
    ],
    { stdio: "ignore" }
  );

  return outMp4;
}

export function extractCoverFrame(videoMp4, outJpg, timestampSec = 1.0) {
  const dur = probeDuration(videoMp4);
  const ts = Math.max(0.1, Math.min(dur - 0.1, timestampSec));
  execFileSync(
    resolveBinary("ffmpeg"),
    ["-y", "-ss", ts.toFixed(2), "-i", videoMp4, "-frames:v", "1", "-q:v", "2", outJpg],
    { stdio: "ignore" }
  );
  return outJpg;
}

export function buildContactSheet(videoMp4, outJpg, { cols = 4, rows = 3 } = {}) {
  const dur = probeDuration(videoMp4);
  const totalThumbs = cols * rows;
  const interval = Math.max(0.2, dur / totalThumbs);
  execFileSync(
    resolveBinary("ffmpeg"),
    [
      "-y",
      "-i",
      videoMp4,
      "-vf",
      `fps=1/${interval.toFixed(3)},scale=360:-1,tile=${cols}x${rows}`,
      "-frames:v",
      "1",
      "-q:v",
      "3",
      outJpg,
    ],
    { stdio: "ignore" }
  );
  return outJpg;
}

/**
 * Create a unique per-video deliverable directory without overwriting prior renders.
 */
export function createUniqueOutputBundleDir(outRoot, baseName) {
  mkdirSync(outRoot, { recursive: true });
  const safeBase = String(baseName || "episode").replace(/[^a-z0-9._-]+/gi, "-").replace(/^-|-$/g, "") || "episode";
  let candidate = join(outRoot, safeBase);
  if (existsSync(candidate)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "").replace("T", "-").slice(0, 15);
    candidate = join(outRoot, `${safeBase}-${stamp}-${randomBytes(2).toString("hex")}`);
  }
  mkdirSync(candidate, { recursive: true });
  return candidate;
}

/**
 * Full end-to-end local video build for an episode.
 */
export async function buildEpisodeVideo({
  episode,
  slug,
  title,
  lines,
  outRoot,
  workRoot,
  organizeByVideo = false,
  language = "en",
  voice,
  aspect = "9:16",
  styleFlags = {},
  ttsProvider = "say",
  useLLMVisuals = true,
  fps = 30,
}) {
  const { width, height } = resolveDimensions(aspect);
  const outputDir = organizeByVideo
    ? createUniqueOutputBundleDir(outRoot, `${episode}-${slug}`)
    : outRoot;
  const reviewDir = organizeByVideo ? outputDir : join(outRoot, "review");
  mkdirSync(outputDir, { recursive: true });
  mkdirSync(reviewDir, { recursive: true });

  let renderWorkDir = null;
  let epDir;
  if (workRoot) {
    mkdirSync(workRoot, { recursive: true });
    renderWorkDir = mkdtempSync(join(workRoot, `${episode}-`));
    epDir = renderWorkDir;
  } else {
    epDir = join(outRoot, "episodes", episode);
    mkdirSync(epDir, { recursive: true });
  }

  // 1. TTS synthesis + per-line timing
  const tts = await synthesizeScript(lines, epDir, { language, voice, provider: ttsProvider });
  const timingFile = join(organizeByVideo ? outputDir : epDir, "timing.json");
  writeFileSync(
    timingFile,
    JSON.stringify({ episode, slug, title, language, aspect, totalDuration: tts.totalDuration, lines: tts.lines }, null, 2),
    "utf8"
  );

  // 2. Ambient music + audio mix + loudnorm
  const seed = [...episode].reduce((a, c) => a + c.charCodeAt(0), 0);
  const ambientWav = generateAmbientBed(join(epDir, "ambient.wav"), tts.totalDuration, { seed });
  const mixedWav = mixAudioTracks(tts.narrationWav, ambientWav, join(epDir, "mixed.wav"));

  // 3. SRT/VTT + transparent PNG subtitles + Scene visual assets
  const subsDir = join(epDir, "subtitles");
  const scenesDir = join(epDir, "scenes");
  const { srtPath, vttPath } = writeSubtitleFiles(
    tts.lines,
    organizeByVideo ? outputDir : epDir,
    `${episode}-${slug}`
  );
  const specs = await planSceneSpecs(title, tts.lines, { language, useLLM: useLLMVisuals });

  // Reuse a single Playwright browser instance across both scene & subtitle renders for speed
  let browser = null;
  let sharedPage = null;
  try {
    const { chromium } = await import("playwright");
    try {
      browser = await chromium.launch({ channel: "chrome", headless: true });
    } catch {
      browser = await chromium.launch({ headless: true });
    }
    const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
    sharedPage = await ctx.newPage();
  } catch {
    sharedPage = null;
  }

  let scenePaths, subtitlePaths;
  try {
    scenePaths = await renderSceneAssets(specs, scenesDir, {
      title,
      width,
      height,
      language,
      styleFlags,
      page: sharedPage,
    });
    subtitlePaths = await renderSubtitleOverlays(tts.lines, subsDir, {
      width,
      height,
      language,
      neon: Boolean(styleFlags.neon),
      page: sharedPage,
    });
  } finally {
    if (browser) await browser.close().catch(() => {});
  }

  // 4. FFmpeg compose MP4
  const videoFile = join(outputDir, `${episode}-${slug}.mp4`);
  composeVideo({
    scenePaths,
    subtitlePaths,
    lineTimings: tts.lines,
    mixedAudioWav: mixedWav,
    outMp4: videoFile,
    width,
    height,
    fps,
    workDir: epDir,
  });

  // 5. Contact sheet + default cover frame
  const sheetFile = join(
    reviewDir,
    organizeByVideo ? `${episode}-contact-sheet.jpg` : `${episode}.jpg`
  );
  buildContactSheet(videoFile, sheetFile, { cols: 4, rows: Math.min(4, Math.max(1, Math.ceil(lines.length / 4))) });

  const coverFile = join(outputDir, `${episode}-cover.jpg`);
  extractCoverFrame(videoFile, coverFile, tts.lines[0] ? (tts.lines[0].start + tts.lines[0].end) / 2 : 1.0);

  // Validate intermediate scene images and clean up temporary render workspace only after all deliverables are saved
  let returnedScenePaths = scenePaths;
  if (renderWorkDir) {
    for (const p of scenePaths) {
      if (!existsSync(p) || statSync(p).size < 2048) {
        throw new Error(`Invalid or empty rendered scene asset: ${p}`);
      }
    }
    const deliverables = [videoFile, coverFile, sheetFile, srtPath, vttPath, timingFile];
    if (deliverables.every((f) => existsSync(f))) {
      rmSync(renderWorkDir, { recursive: true, force: true });
      returnedScenePaths = [];
    }
  }

  return {
    episode,
    outputDir,
    videoFile,
    coverFile,
    sheetFile,
    srtPath,
    vttPath,
    timingFile,
    duration: tts.totalDuration,
    width,
    height,
    voice: tts.voice,
    scenePaths: returnedScenePaths,
    subtitlePaths: renderWorkDir ? [] : subtitlePaths,
    specs,
  };
}
