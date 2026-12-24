#!/usr/bin/env node
// V2 Visual Quality Test: multi-shot, 20-30s Hindi 2D cartoon with Kokoro speech only (no background drone).

import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { resolveBinary } from "../lib/platform.mjs";
import { resolveRenderTempDir, resolveVideoOutputDir, setActiveChannel } from "../lib/store.mjs";
import { renderAnimatedCartoonEpisode } from "../lib/animation/renderer.mjs";

setActiveChannel("default");

const dialogueLines = [
  {
    profile: "narrator",
    text: "ग्यारह बज चुके थे, और आरव अपनी पढ़ाई की मेज़ पर बैठा था।",
  },
  {
    profile: "narrator",
    text: "उसने मेज़ से लाल किताब उठाई, कवर खोला, और पन्ने पलटे।",
  },
  {
    profile: "boy",
    text: "चलो, आज के विज्ञान के ज़रूरी नोट्स लिखता हूँ!",
  },
  {
    profile: "narrator",
    text: "पेंसिल से कॉपी में लिखते-लिखते उसकी आँखें थकने लगीं।",
  },
  {
    profile: "boy",
    text: "अरे, बारह बज गए! चलो अब थोड़ा आराम करता हूँ।",
  },
];

const res = await renderAnimatedCartoonEpisode({
  episode: "cartoon-v2",
  slug: "boy-study",
  title: "रात की पढ़ाई V2 — Multi-Shot 2D Cartoon",
  dialogueLines,
  actors: [{ id: "boy", preset: "boy" }],
  outRoot: resolveVideoOutputDir("default"),
  workRoot: resolveRenderTempDir("default"),
  language: "hi",
  aspect: "9:16",
  fps: 30,
  ttsProvider: "auto",
});

// Generate 4-frame consecutive inspection strips around key actions for visual verification
const stripsDir = join(res.outputDir, "qa-strips");
mkdirSync(stripsDir, { recursive: true });
const ffmpegBin = resolveBinary("ffmpeg");
const dur = res.duration;
const scale = dur / 26;

const strips = [
  { name: "01-book-pickup", ts: +(3.65 * scale).toFixed(2), step: 6 },
  { name: "02-page-turn", ts: +(8.7 * scale).toFixed(2), step: 5 },
  { name: "03-pencil-pickup", ts: +(11.75 * scale).toFixed(2), step: 6 },
  { name: "04-writing", ts: +(14.2 * scale).toFixed(2), step: 8 },
  { name: "05-expression-yawn", ts: +(19.8 * scale).toFixed(2), step: 7 },
  { name: "06-stand-stretch-clock", ts: +(23.5 * scale).toFixed(2), step: 6 },
];

for (const st of strips) {
  const outStrip = join(stripsDir, `${st.name}.jpg`);
  execFileSync(
    ffmpegBin,
    [
      "-y",
      "-ss",
      String(st.ts),
      "-i",
      res.videoFile,
      "-vf",
      `select='not(mod(n,${st.step}))',scale=360:-1,tile=4x1`,
      "-frames:v",
      "1",
      "-q:v",
      "3",
      outStrip,
    ],
    { stdio: "ignore" }
  );
}

// Inspect audio track silence & volume characteristics
const silenceCheck = spawnSync(
  ffmpegBin,
  ["-i", res.videoFile, "-af", "silencedetect=noise=-45dB:d=0.25", "-f", "null", "-"],
  { encoding: "utf8" }
);

console.log(
  JSON.stringify(
    {
      episode: res.episode,
      outputDir: res.outputDir,
      videoFile: res.videoFile,
      coverFile: res.coverFile,
      sheetFile: res.sheetFile,
      stripsDir,
      qaFile: res.qaFile,
      fps: res.fps,
      totalFrames: res.totalFrames,
      duration: res.duration,
      renderSeconds: res.renderSeconds,
      ttsProvider: res.tts.provider,
      ttsDevice: res.tts.device,
      qaPass: res.qa.pass,
      qaProbe: res.qa.probe,
      qaAudio: res.qa.audio,
      silenceLog: String(silenceCheck.stderr || "")
        .split(/\r?\n/)
        .filter((l) => l.includes("silence_"))
        .slice(0, 8),
    },
    null,
    2
  )
);
