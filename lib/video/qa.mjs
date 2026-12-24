// Automated deterministic + AI-assisted frame and media QA checks.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { resolveBinary } from "../platform.mjs";
import { ask } from "../llm.mjs";

export function probeVideo(videoFile) {
  const out = execFileSync(
    resolveBinary("ffprobe"),
    ["-v", "error", "-show_format", "-show_streams", "-of", "json", videoFile],
    { encoding: "utf8" }
  );
  const j = JSON.parse(out);
  const v = (j.streams || []).find((s) => s.codec_type === "video");
  const a = (j.streams || []).find((s) => s.codec_type === "audio");
  return {
    duration: parseFloat(j.format?.duration || "0"),
    sizeBytes: statSync(videoFile).size,
    width: v?.width || 0,
    height: v?.height || 0,
    videoCodec: v?.codec_name || null,
    audioCodec: a?.codec_name || null,
    sampleRate: Number(a?.sample_rate || 0),
  };
}

export function getAudioStats(videoFile) {
  const res = spawnSync(resolveBinary("ffmpeg"), ["-i", videoFile, "-af", "volumedetect", "-f", "null", "-"], {
    encoding: "utf8",
  });
  const text = String(res.stderr || res.stdout || "");
  const meanMatch = text.match(/mean_volume:\s*([-\d.]+)\s*dB/);
  const maxMatch = text.match(/max_volume:\s*([-\d.]+)\s*dB/);
  return {
    meanDb: meanMatch ? parseFloat(meanMatch[1]) : null,
    maxDb: maxMatch ? parseFloat(maxMatch[1]) : null,
  };
}

function checkSceneImages(imageFiles) {
  const bad = [];
  for (const f of imageFiles) {
    try {
      const sz = statSync(f).size;
      if (sz < 2048) bad.push({ file: f, error: `too small (${sz} bytes)` });
    } catch (e) {
      bad.push({ file: f, error: e.message });
    }
  }
  return bad;
}

export function detectBlackIntervals(videoFile) {
  const res = spawnSync(
    resolveBinary("ffmpeg"),
    ["-i", videoFile, "-vf", "blackdetect=d=0.5:pix_th=0.10", "-an", "-f", "null", "-"],
    { encoding: "utf8" }
  );
  const text = String(res.stderr || "");
  const matches = [...text.matchAll(/black_start:([\d.]+)\s+black_end:([\d.]+)\s+black_duration:([\d.]+)/g)];
  return matches.map((m) => ({
    start: parseFloat(m[1]),
    end: parseFloat(m[2]),
    duration: parseFloat(m[3]),
  }));
}

export async function runVideoQA({
  videoFile,
  sheetFile,
  scenePaths = [],
  specs = [],
  expectedWidth,
  expectedHeight,
  expectedDuration,
  useLLM = true,
}) {
  const issues = [];
  if (!existsSync(videoFile)) {
    return { pass: false, issues: [`Missing output video: ${videoFile}`], probe: null, audio: null };
  }

  const probe = probeVideo(videoFile);
  if (probe.sizeBytes < 10_000) issues.push(`Video file too small (${probe.sizeBytes} bytes)`);
  if (!probe.videoCodec) issues.push("Missing video stream");
  if (!probe.audioCodec) issues.push("Missing audio stream");
  if (expectedWidth && probe.width !== expectedWidth) issues.push(`Width ${probe.width} != expected ${expectedWidth}`);
  if (expectedHeight && probe.height !== expectedHeight) issues.push(`Height ${probe.height} != expected ${expectedHeight}`);
  if (expectedDuration && Math.abs(probe.duration - expectedDuration) > 1.5) {
    issues.push(`Duration ${probe.duration.toFixed(2)}s differs from audio timing ${expectedDuration.toFixed(2)}s`);
  }

  const audio = getAudioStats(videoFile);
  if (audio.meanDb !== null && audio.meanDb < -48) {
    issues.push(`Audio track is nearly silent (mean ${audio.meanDb} dB)`);
  }

  if (sheetFile && !existsSync(sheetFile)) {
    issues.push("Contact sheet JPG missing");
  }

  const blankScenes = checkSceneImages(scenePaths);
  for (const b of blankScenes) {
    issues.push(`Invalid or empty scene image: ${b.file} (${b.error})`);
  }

  const blackIntervals = detectBlackIntervals(videoFile);
  for (const bi of blackIntervals) {
    issues.push(`Black video segment detected (${bi.start.toFixed(2)}s-${bi.end.toFixed(2)}s)`);
  }

  let llmReview = null;
  if (useLLM && specs.length > 0) {
    try {
      llmReview = await ask(
        `Review these video scene specs for readability and pacing:\n` +
          specs.map((s) => `${s.index}: [${s.visualType}] "${s.headline}" | nodes=${JSON.stringify(s.nodes)}`).join("\n") +
          `\nDeterministic probe: ${probe.width}x${probe.height}, ${probe.duration.toFixed(2)}s, audio mean=${audio.meanDb}dB, issues=${issues.length}`,
        {
          system: "You are a strict video QA reviewer. Flag only real visual text overflow, empty nodes, or stream defects.",
          schema: {
            type: "object",
            required: ["pass", "notes"],
            properties: {
              pass: { type: "boolean" },
              notes: { type: "array", items: { type: "string" } },
            },
          },
        }
      );
    } catch {
      llmReview = null;
    }
  }

  return {
    pass: issues.length === 0,
    issues,
    probe,
    audio,
    llmReview,
  };
}
