// Modular local TTS engine supporting English ("en") and Hindi ("hi").
// Uses macOS `say` natively offline, with extensible adapters for `piper` or `espeak-ng` if installed.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";

const DEFAULT_VOICES = {
  en: ["Samantha", "Daniel", "Rishi", "Alex", "Karen"],
  hi: ["Lekha"],
};

/**
 * Parse ReelCraft markup `[spoken|SHOWN]` into spoken text vs display caption text.
 */
export function parseLineMarkup(line) {
  const raw = String(line || "").trim();
  const spoken = raw.replace(/\[([^|\]]+)\|([^\]]+)\]/g, "$1").replace(/\s+/g, " ").trim();
  const shown = raw.replace(/\[([^|\]]+)\|([^\]]+)\]/g, "$2").replace(/\s+/g, " ").trim();
  return { raw, spoken, shown };
}

export function listSayVoices() {
  try {
    const out = execFileSync("say", ["-v", "?"], { encoding: "utf8", timeout: 10_000 });
    const seen = new Set();
    const voices = [];
    for (const line of out.split(/\r?\n/)) {
      const m = line.match(/^(.+?)\s+([a-z]{2,3}_[A-Z]{2})\s+#/);
      if (!m) continue;
      const fullName = m[1].trim();
      const shortName = fullName.replace(/\s*\(.*$/, "").trim();
      const locale = m[2];
      const key = `${shortName.toLowerCase()}|${locale}`;
      if (seen.has(key)) continue;
      seen.add(key);
      voices.push({ name: shortName, fullName, locale });
    }
    return voices;
  } catch {
    return [];
  }
}

export function resolveVoice({ language = "en", voice } = {}) {
  const lang = String(language || "en").toLowerCase().startsWith("hi") ? "hi" : "en";
  const installed = listSayVoices();
  const findMatch = (target) => {
    const t = String(target || "").toLowerCase();
    return installed.find((v) => v.name.toLowerCase() === t || v.fullName.toLowerCase() === t);
  };

  if (voice) {
    const direct = findMatch(voice);
    if (direct) return direct.name;
  }

  for (const cand of DEFAULT_VOICES[lang]) {
    const m = findMatch(cand);
    if (m) return m.name;
  }

  const localePrefix = lang === "hi" ? "hi_" : "en_";
  const byLocale = installed.find((v) => v.locale.toLowerCase().startsWith(localePrefix));
  if (byLocale) return byLocale.name;
  return installed[0]?.name || "Samantha";
}

export function probeDuration(audioFile) {
  const out = execFileSync(
    "ffprobe",
    ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", audioFile],
    { encoding: "utf8" }
  ).trim();
  const sec = parseFloat(out);
  if (!Number.isFinite(sec) || sec <= 0) {
    throw new Error(`Invalid audio duration from ffprobe for ${audioFile}: "${out}"`);
  }
  return sec;
}

function synthesizeWithSay(text, outWav, { voice, rate = 175 }) {
  const aiff = outWav.replace(/\.wav$/i, ".aiff");
  execFileSync("say", ["-v", voice, "-r", String(rate), "-o", aiff, "--", text], { stdio: "ignore", timeout: 30_000 });
  try {
    // Convert AIFF -> 48kHz stereo WAV with a tiny 0.12s tail pad for clean pacing
    execFileSync(
      "ffmpeg",
      ["-y", "-i", aiff, "-ar", "48000", "-ac", "2", "-af", "apad=pad_dur=0.12", "-c:a", "pcm_s16le", outWav],
      { stdio: "ignore", timeout: 30_000 }
    );
  } finally {
    if (existsSync(aiff)) unlinkSync(aiff);
  }
}

function synthesizeWithPiper(text, outWav, { modelPath }) {
  if (!modelPath || !existsSync(modelPath)) {
    throw new Error(`Piper model not found: ${modelPath}`);
  }
  execFileSync("piper", ["--model", modelPath, "--output_file", outWav], { input: text, stdio: ["pipe", "ignore", "ignore"] });
}

function synthesizeWithEspeak(text, outWav, { language = "en" }) {
  const lang = language.startsWith("hi") ? "hi" : "en";
  execFileSync("espeak-ng", ["-v", lang, "-w", outWav, text], { stdio: "ignore" });
}

export function availableTtsBackends() {
  const backends = [];
  for (const [name, bin] of [["say", "say"], ["piper", "piper"], ["espeak-ng", "espeak-ng"]]) {
    try {
      execFileSync("which", [bin], { stdio: "ignore" });
      backends.push(name);
    } catch {
      // not installed
    }
  }
  return backends;
}

/**
 * Synthesize all script lines into individual WAVs + combined narration WAV + exact timing JSON.
 */
export async function synthesizeScript(
  lines,
  outDir,
  { language = "en", voice, rate = 175, provider = "say", piperModelPath } = {}
) {
  if (!Array.isArray(lines) || lines.length === 0) {
    throw new Error("Cannot synthesize empty script lines.");
  }

  mkdirSync(outDir, { recursive: true });
  const linesDir = join(outDir, "tts-lines");
  mkdirSync(linesDir, { recursive: true });

  const resolvedVoice = provider === "say" ? resolveVoice({ language, voice }) : voice || language;
  const lineTimings = [];
  const wavFiles = [];
  let cursor = 0;

  for (let i = 0; i < lines.length; i++) {
    const { spoken, shown } = parseLineMarkup(lines[i]);
    const wavPath = join(linesDir, `line-${String(i).padStart(2, "0")}.wav`);
    const speechText = spoken || shown || "...";

    if (provider === "piper") {
      synthesizeWithPiper(speechText, wavPath, { modelPath: piperModelPath });
    } else if (provider === "espeak-ng") {
      synthesizeWithEspeak(speechText, wavPath, { language });
    } else {
      synthesizeWithSay(speechText, wavPath, { voice: resolvedVoice, rate });
    }

    const dur = probeDuration(wavPath);
    lineTimings.push({
      index: i,
      spoken: speechText,
      shown: shown || speechText,
      start: +cursor.toFixed(3),
      end: +(cursor + dur).toFixed(3),
      duration: +dur.toFixed(3),
      wavPath,
    });
    wavFiles.push(wavPath);
    cursor += dur;
  }

  // Concatenate all line WAVs cleanly via FFmpeg concat demuxer
  const listFile = join(linesDir, "concat.txt");
  writeFileSync(listFile, wavFiles.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join("\n"), "utf8");
  const narrationWav = join(outDir, "narration.wav");
  execFileSync(
    "ffmpeg",
    ["-y", "-f", "concat", "-safe", "0", "-i", listFile, "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", narrationWav],
    { stdio: "ignore" }
  );

  const totalDuration = probeDuration(narrationWav);
  return {
    provider,
    language,
    voice: resolvedVoice,
    narrationWav,
    totalDuration: +totalDuration.toFixed(3),
    lines: lineTimings,
  };
}
