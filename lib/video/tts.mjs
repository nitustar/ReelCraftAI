// Modular local TTS engine supporting English ("en") and Hindi ("hi").
// Uses macOS `say` on darwin, local Kokoro-82M (via isolated .venv-tts) as primary provider on Windows,
// Windows SAPI5 fallback, and extensible `piper` / `espeak-ng` adapters.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { findBinary, resolveBinary, toFfmpegConcatPath } from "../platform.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

const DEFAULT_VOICES = {
  en: ["Samantha", "Daniel", "Rishi", "Alex", "Karen"],
  hi: ["Lekha"],
};

const DEFAULT_SAPI_VOICES = {
  en: ["Microsoft Zira Desktop", "Microsoft David Desktop", "Microsoft Mark Desktop", "Microsoft Hazel Desktop"],
  hi: ["Microsoft Hemant Desktop", "Microsoft Kalpana Desktop", "Microsoft Hemant", "Microsoft Kalpana"],
};

const LEGACY_MAC_VOICES = new Set(["Samantha", "Lekha", "Daniel", "Rishi", "Alex", "Karen"]);

let _sapiVoicesCache = null;

export function getKokoroPaths() {
  const pyEnv = (process.env.REELCRAFT_KOKORO_PYTHON || "").trim();
  const venvPy =
    process.platform === "win32"
      ? join(ROOT, ".venv-tts", "Scripts", "python.exe")
      : join(ROOT, ".venv-tts", "bin", "python");
  const modelDir = process.env.REELCRAFT_KOKORO_DIR
    ? resolve(ROOT, process.env.REELCRAFT_KOKORO_DIR)
    : join(ROOT, "models", "tts", "kokoro-82m");
  const profilesPath = process.env.REELCRAFT_TTS_PROFILES
    ? resolve(ROOT, process.env.REELCRAFT_TTS_PROFILES)
    : join(ROOT, "tts-profiles.json");
  return {
    pythonBin: pyEnv ? resolve(ROOT, pyEnv) : venvPy,
    workerScript: join(ROOT, "lib", "video", "kokoro_tts.py"),
    modelDir,
    profilesPath,
  };
}

export function isKokoroReady() {
  const { pythonBin, workerScript, modelDir } = getKokoroPaths();
  return (
    existsSync(pythonBin) &&
    existsSync(workerScript) &&
    existsSync(join(modelDir, "kokoro-v1_0.pth")) &&
    existsSync(join(modelDir, "config.json"))
  );
}

export function loadKokoroProfiles() {
  const { profilesPath } = getKokoroPaths();
  if (!existsSync(profilesPath)) return { provider: "kokoro", sampleRate: 24000, profiles: {} };
  return JSON.parse(readFileSync(profilesPath, "utf8"));
}

/**
 * Parse ReelCraft markup `[spoken|SHOWN]` into spoken text vs display caption text.
 */
export function parseLineMarkup(line) {
  const raw = String(line || "").trim();
  const spoken = raw.replace(/\[([^|\]]+)\|([^\]]+)\]/g, "$1").replace(/\s+/g, " ").trim();
  const shown = raw.replace(/\[([^|\]]+)\|([^\]]+)\]/g, "$2").replace(/\s+/g, " ").trim();
  return { raw, spoken, shown };
}

export function resolveTtsProvider(provider = "auto") {
  const p = String(provider || "auto").trim().toLowerCase();
  if (process.platform === "darwin") {
    return p === "auto" ? "say" : p;
  }
  if (process.platform === "win32") {
    if (p === "auto" || p === "say") {
      return isKokoroReady() ? "kokoro" : "sapi";
    }
    return p;
  }
  if (p === "auto" || p === "say") {
    if (isKokoroReady()) return "kokoro";
    if (findBinary("piper")) return "piper";
    if (findBinary("espeak-ng")) return "espeak-ng";
  }
  return p;
}

export function listSayVoices() {
  if (process.platform !== "darwin") return [];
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

export function listSapiVoices({ refresh = false } = {}) {
  if (process.platform !== "win32") return [];
  if (_sapiVoicesCache && !refresh) return _sapiVoicesCache;

  const psBin = resolveBinary("powershell.exe");
  const script = [
    "Add-Type -AssemblyName System.Speech;",
    "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer;",
    "try {",
    "  $s.GetInstalledVoices() | Where-Object { $_.Enabled } | ForEach-Object {",
    '    $v = $_.VoiceInfo; Write-Output ($v.Name + "`t" + $v.Culture.Name.Replace("-", "_"))',
    "  }",
    "} finally { $s.Dispose() }",
  ].join(" ");

  try {
    const out = execFileSync(psBin, ["-NoProfile", "-NonInteractive", "-Command", script], {
      encoding: "utf8",
      timeout: 15_000,
    });
    const voices = [];
    const seen = new Set();
    for (const line of out.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || !trimmed.includes("\t")) continue;
      const [name, locale] = trimmed.split("\t").map((s) => s.trim());
      if (!name || seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());
      voices.push({ name, fullName: name, locale: locale || "en_US" });
    }
    _sapiVoicesCache = voices;
    return voices;
  } catch {
    return [];
  }
}

export function resolveVoice({ language = "en", voice, profile = "narrator", provider = "auto" } = {}) {
  const lang = String(language || "en").toLowerCase().startsWith("hi") ? "hi" : "en";
  const activeProvider = resolveTtsProvider(provider);

  if (activeProvider === "kokoro") {
    const { modelDir } = getKokoroPaths();
    if (voice && !LEGACY_MAC_VOICES.has(voice) && existsSync(join(modelDir, "voices", `${voice}.pt`))) {
      return voice;
    }
    const cfg = loadKokoroProfiles();
    const prof = cfg.profiles?.[profile] || cfg.profiles?.narrator || {};
    const v = prof[lang]?.voice;
    if (v && existsSync(join(modelDir, "voices", `${v}.pt`))) return v;
    return lang === "hi" ? "hm_omega" : "am_michael";
  }

  if (activeProvider === "sapi") {
    const installed = listSapiVoices();
    const findMatch = (target) => {
      const t = String(target || "").toLowerCase();
      return installed.find((v) => v.name.toLowerCase() === t);
    };

    if (voice && !LEGACY_MAC_VOICES.has(voice)) {
      const direct = findMatch(voice);
      if (direct) return direct.name;
    }

    for (const cand of DEFAULT_SAPI_VOICES[lang]) {
      const m = findMatch(cand);
      if (m) return m.name;
    }

    const localePrefix = lang === "hi" ? "hi_" : "en_";
    const byLocale = installed.find((v) => v.locale.toLowerCase().startsWith(localePrefix));
    if (byLocale) return byLocale.name;
    return lang === "hi" ? null : installed[0]?.name || null;
  }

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
    resolveBinary("ffprobe"),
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
      resolveBinary("ffmpeg"),
      ["-y", "-i", aiff, "-ar", "48000", "-ac", "2", "-af", "apad=pad_dur=0.12", "-c:a", "pcm_s16le", outWav],
      { stdio: "ignore", timeout: 30_000 }
    );
  } finally {
    if (existsSync(aiff)) unlinkSync(aiff);
  }
}

function synthesizeWithSapi(text, outWav, { voice, rate = 175 }) {
  const psBin = resolveBinary("powershell.exe");
  const rawWav = outWav.replace(/\.wav$/i, ".sapi.wav");
  const sapiRate = Math.max(-10, Math.min(10, Math.round((Number(rate || 175) - 175) / 15)));
  const script = [
    "Add-Type -AssemblyName System.Speech;",
    "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer;",
    "try {",
    "  if ($env:REELCRAFT_TTS_VOICE) { $s.SelectVoice($env:REELCRAFT_TTS_VOICE) };",
    "  $s.Rate = [int]$env:REELCRAFT_TTS_RATE;",
    "  $s.SetOutputToWaveFile($env:REELCRAFT_TTS_OUT);",
    "  $s.Speak($env:REELCRAFT_TTS_TEXT);",
    "  $s.SetOutputToNull();",
    "} finally { $s.Dispose() }",
  ].join(" ");

  execFileSync(psBin, ["-NoProfile", "-NonInteractive", "-Command", script], {
    stdio: "ignore",
    timeout: 30_000,
    env: {
      ...process.env,
      REELCRAFT_TTS_TEXT: text,
      REELCRAFT_TTS_VOICE: voice || "",
      REELCRAFT_TTS_RATE: String(sapiRate),
      REELCRAFT_TTS_OUT: rawWav,
    },
  });

  try {
    if (!existsSync(rawWav) || statSync(rawWav).size <= 100) {
      throw new Error(
        `Windows SAPI voice "${voice || "default"}" produced empty audio (the voice may not support this script's language).`
      );
    }
    execFileSync(
      resolveBinary("ffmpeg"),
      ["-y", "-i", rawWav, "-ar", "48000", "-ac", "2", "-af", "apad=pad_dur=0.12", "-c:a", "pcm_s16le", outWav],
      { stdio: "ignore", timeout: 30_000 }
    );
  } finally {
    if (existsSync(rawWav)) unlinkSync(rawWav);
  }
}

function synthesizeWithPiper(text, outWav, { modelPath }) {
  if (!modelPath || !existsSync(modelPath)) {
    throw new Error(`Piper model not found: ${modelPath}`);
  }
  execFileSync(resolveBinary("piper"), ["--model", modelPath, "--output_file", outWav], {
    input: text,
    stdio: ["pipe", "ignore", "ignore"],
  });
}

function synthesizeWithEspeak(text, outWav, { language = "en" }) {
  const lang = language.startsWith("hi") ? "hi" : "en";
  execFileSync(resolveBinary("espeak-ng"), ["-v", lang, "-w", outWav, text], { stdio: "ignore" });
}

export function availableTtsBackends() {
  const backends = [];
  if (process.platform === "darwin" && findBinary("say")) backends.push("say");
  if (isKokoroReady()) backends.push("kokoro");
  if (process.platform === "win32" && listSapiVoices().length > 0) backends.push("sapi");
  if (findBinary("piper")) backends.push("piper");
  if (findBinary("espeak-ng")) backends.push("espeak-ng");
  return backends;
}

function normalizeWavTo48k(rawWav, outWav) {
  execFileSync(
    resolveBinary("ffmpeg"),
    ["-y", "-i", rawWav, "-ar", "48000", "-ac", "2", "-af", "apad=pad_dur=0.12", "-c:a", "pcm_s16le", outWav],
    { stdio: "ignore", timeout: 30_000 }
  );
}

function synthesizeBatchWithKokoro(items, linesDir, { device = "auto" } = {}) {
  const { pythonBin, workerScript, modelDir, profilesPath } = getKokoroPaths();
  if (!isKokoroReady()) {
    throw new Error(`Kokoro-82M runtime or model files missing under ${modelDir}`);
  }
  const batchFile = join(linesDir, "kokoro-batch.json");
  const rawWavs = items.map((_, i) => join(linesDir, `line-${String(i).padStart(2, "0")}.kokoro.wav`));
  const payload = items.map((item, i) => ({
    text: item.spoken,
    language: item.language,
    profile: item.profile,
    voice: item.voice,
    speed: item.speed,
    out: rawWavs[i],
    overwrite: true,
  }));
  writeFileSync(batchFile, JSON.stringify(payload, null, 2), "utf8");

  try {
    const stdout = execFileSync(
      pythonBin,
      [
        workerScript,
        "--model-dir",
        modelDir,
        "--profiles",
        profilesPath,
        "--device",
        device,
        "--batch-json",
        batchFile,
        "--overwrite",
      ],
      {
        encoding: "utf8",
        timeout: 180_000,
        env: {
          ...process.env,
          HF_HUB_OFFLINE: "1",
          TRANSFORMERS_OFFLINE: "1",
        },
      }
    );
    const parsed = JSON.parse(stdout);
    for (let i = 0; i < items.length; i++) {
      normalizeWavTo48k(rawWavs[i], items[i].wavPath);
    }
    return parsed.results || [];
  } finally {
    if (existsSync(batchFile)) unlinkSync(batchFile);
    for (const rw of rawWavs) {
      if (existsSync(rw)) unlinkSync(rw);
    }
  }
}

/**
 * Synthesize all script lines into individual WAVs + combined narration WAV + exact timing JSON.
 */
export async function synthesizeScript(
  lines,
  outDir,
  { language = "en", voice, profile = "narrator", speed, rate = 175, provider = "auto", device = "auto", piperModelPath } = {}
) {
  if (!Array.isArray(lines) || lines.length === 0) {
    throw new Error("Cannot synthesize empty script lines.");
  }

  mkdirSync(outDir, { recursive: true });
  const linesDir = join(outDir, "tts-lines");
  mkdirSync(linesDir, { recursive: true });

  const activeProvider = resolveTtsProvider(provider);
  const isHindi = String(language || "en").toLowerCase().startsWith("hi");
  const resolvedVoice =
    activeProvider === "say" || activeProvider === "sapi" || activeProvider === "kokoro"
      ? resolveVoice({ language, voice, profile, provider: activeProvider })
      : voice || language;

  if (activeProvider === "sapi" && !resolvedVoice) {
    throw new Error(
      isHindi
        ? 'No Hindi ("hi") Windows SAPI voice is installed. Install a Windows Hindi speech voice or configure Kokoro / Piper / eSpeak-NG.'
        : "No Windows SAPI speech voice is installed."
    );
  }

  const prepared = lines.map((entry, i) => {
    const isObj = entry && typeof entry === "object";
    const lineText = isObj ? entry.text : entry;
    const { spoken, shown } = parseLineMarkup(lineText);
    const lineLang = (isObj && entry.language) || language;
    const lineProfile = (isObj && entry.profile) || profile;
    const lineVoice = (isObj && entry.voice) || (activeProvider === "kokoro" && isObj && entry.profile ? undefined : resolvedVoice);
    const lineSpeed = isObj && entry.speed !== undefined ? entry.speed : speed;
    return {
      index: i,
      spoken: spoken || shown || "...",
      shown: shown || spoken || "...",
      language: lineLang,
      profile: lineProfile,
      voice: lineVoice,
      speed: lineSpeed,
      wavPath: join(linesDir, `line-${String(i).padStart(2, "0")}.wav`),
    };
  });

  let kokoroMeta = null;
  if (activeProvider === "kokoro") {
    kokoroMeta = synthesizeBatchWithKokoro(prepared, linesDir, { device });
  } else {
    for (const item of prepared) {
      if (activeProvider === "piper") {
        synthesizeWithPiper(item.spoken, item.wavPath, { modelPath: piperModelPath });
      } else if (activeProvider === "espeak-ng") {
        synthesizeWithEspeak(item.spoken, item.wavPath, { language: item.language });
      } else if (activeProvider === "sapi") {
        synthesizeWithSapi(item.spoken, item.wavPath, { voice: resolvedVoice, rate });
      } else {
        synthesizeWithSay(item.spoken, item.wavPath, { voice: resolvedVoice, rate });
      }
    }
  }

  const lineTimings = [];
  const wavFiles = [];
  let cursor = 0;

  for (let i = 0; i < prepared.length; i++) {
    const item = prepared[i];
    const dur = probeDuration(item.wavPath);
    lineTimings.push({
      index: i,
      spoken: item.spoken,
      shown: item.shown,
      profile: item.profile,
      voice: kokoroMeta?.[i]?.voice || item.voice || resolvedVoice,
      start: +cursor.toFixed(3),
      end: +(cursor + dur).toFixed(3),
      duration: +dur.toFixed(3),
      wavPath: item.wavPath,
    });
    wavFiles.push(item.wavPath);
    cursor += dur;
  }

  // Concatenate all line WAVs cleanly via FFmpeg concat demuxer
  const listFile = join(linesDir, "concat.txt");
  writeFileSync(listFile, wavFiles.map((f) => `file '${toFfmpegConcatPath(f)}'`).join("\n"), "utf8");
  const narrationWav = join(outDir, "narration.wav");
  execFileSync(
    resolveBinary("ffmpeg"),
    ["-y", "-f", "concat", "-safe", "0", "-i", listFile, "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", narrationWav],
    { stdio: "ignore" }
  );

  const totalDuration = probeDuration(narrationWav);
  return {
    provider: activeProvider,
    language,
    voice: kokoroMeta?.[0]?.voice || resolvedVoice,
    device: kokoroMeta?.[0]?.device || null,
    narrationWav,
    totalDuration: +totalDuration.toFixed(3),
    lines: lineTimings,
  };
}
