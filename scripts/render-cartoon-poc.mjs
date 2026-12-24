#!/usr/bin/env node
// Proof-of-concept renderer for the 2D skeletal cartoon boy studying at night (Hindi + Kokoro).

import { resolveRenderTempDir, resolveVideoOutputDir, setActiveChannel } from "../lib/store.mjs";
import { renderAnimatedCartoonEpisode } from "../lib/animation/renderer.mjs";

setActiveChannel("default");

const dialogueLines = [
  {
    profile: "narrator",
    text: "रात के ग्यारह बज चुके थे, और आरव अपनी पढ़ाई की मेज़ पर बैठा था।",
  },
  {
    profile: "narrator",
    text: "उसने मेज़ पर रखी लाल किताब उठाई, उसका कवर खोला, और पन्ने पलटने लगा।",
  },
  {
    profile: "boy",
    text: "हम्म, आज के विज्ञान के नोट्स मुझे अपनी कॉपी में अच्छे से लिखने होंगे!",
  },
  {
    profile: "narrator",
    text: "पेंसिल उठाकर आरव ध्यान से अपनी नोटबुक में लिखने लगा।",
  },
  {
    profile: "narrator",
    text: "काफ़ी देर पढ़ने के बाद उसकी आँखें थकने लगीं, और उसे ज़ोर से जम्हाई आ गई।",
  },
  {
    profile: "boy",
    text: "अरे, घड़ी तो आधी रात दिखा रही है! बस थोड़ा और पढ़कर सो जाऊँगा।",
  },
];

const aspect = process.argv.includes("--aspect")
  ? process.argv[process.argv.indexOf("--aspect") + 1]
  : "9:16";

const res = await renderAnimatedCartoonEpisode({
  episode: "cartoon-poc",
  slug: "boy-night-study",
  title: "रात की पढ़ाई — 2D Cartoon POC",
  dialogueLines,
  actors: [{ id: "boy", preset: "boy" }],
  outRoot: resolveVideoOutputDir("default"),
  workRoot: resolveRenderTempDir("default"),
  language: "hi",
  aspect,
  fps: 30,
  ttsProvider: "auto",
});

console.log(
  JSON.stringify(
    {
      episode: res.episode,
      outputDir: res.outputDir,
      videoFile: res.videoFile,
      coverFile: res.coverFile,
      sheetFile: res.sheetFile,
      srtPath: res.srtPath,
      vttPath: res.vttPath,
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
      unsupportedActions: res.unsupportedActions,
    },
    null,
    2
  )
);
