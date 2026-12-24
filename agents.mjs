// The 12 agents from the reel, adapted to Bitsnlogic (YouTube Shorts, code-drawn "box world" videos).
// Each agent reads/writes the shared JSON store, so any step can be re-run on its own.
import { readFileSync, existsSync, writeFileSync, statSync, mkdirSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import { ask } from "./lib/llm.mjs";
import {
  cfg,
  ROOT,
  channelDataDir,
  resolveVideoOutputDir,
  resolveRenderTempDir,
  getActiveChannel,
  hookBank,
  contentMap,
  lessons,
  posted,
  readJSON,
  writeJSON,
} from "./lib/store.mjs";
import { runBrowserResearch, runApiResearch, median } from "./lib/research.mjs";
import { verifyScript } from "./lib/factcheck.mjs";
import { buildEpisodeVideo, extractCoverFrame } from "./lib/video/engine.mjs";
import { runVideoQA } from "./lib/video/qa.mjs";
import * as yt from "./lib/youtube.mjs";
import * as tg from "./lib/telegram.mjs";

const prompt = (name, vars) =>
  readFileSync(join(ROOT, "prompts", name + ".md"), "utf8").replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? "");
const chDir = () => channelDataDir(getActiveChannel());
const outDir = () => resolveVideoOutputDir(getActiveChannel());
const useOrganizedBundle = () =>
  process.platform === "win32" ||
  Boolean((process.env.REELCRAFT_OUTPUT_DIR || "").trim() || (cfg().video?.outputDir || "").trim());
const scriptsPath = () => join(chDir(), "scripts.json");
const words = (lines) => lines.join(" ").replace(/\[([^|\]]+)\|[^\]]+\]/g, "$1").split(/\s+/).filter(Boolean).length;
const shown = (lines) => lines.map((l, i) => `${i}: ${l}`).join("\n");
const langInstruction = (lang) =>
  String(lang || "en").toLowerCase().startsWith("hi")
    ? "Language: Hindi (Devanagari script only, natural conversational Hindi). Keep technical acronyms like GPS/USB/WiFi readable."
    : "Language: English (simple, conversational spoken English).";

// 1. RESEARCH: last N uploads of each niche channel -> outliers (views >= multiple x that channel's median)
export async function research(s) {
  const c = cfg().research;
  const channelId = getActiveChannel();
  if ((c.mode || "browser") === "browser") return runBrowserResearch(s, { channelId });
  return runApiResearch(s, { channelId });
}

const channelStatsPath = () => join(chDir(), "channel-stats.json");
const ourPerformance = () => {
  const st = readJSON(channelStatsPath(), null);
  if (!st) return "(unknown yet)";
  const s = [...st.shorts].sort((a, b) => b.views - a.views);
  return `Our normal is ${st.median} views. Best: ` + s.slice(0, 5).map((v) => `"${v.title}" ${v.multiple}x`).join("; ") +
    ". Worst: " + s.slice(-3).map((v) => `"${v.title}" ${v.multiple}x`).join("; ");
};

// 2. HOOK: how each outlier starts -> hook bank
export async function hooks(s) {
  if (!s.outliers?.length) return s.note("hooks: no outliers today, bank unchanged");
  const bank = hookBank.get();
  const language = s.language || cfg().language || "en";
  const r = await ask(prompt("hooks", { niche: cfg().niche, languageInstruction: langInstruction(language),
    outliers: s.outliers.map((o) => `- "${o.title}" (${o.channel}, ${o.views.toLocaleString()} views, ${o.multiple}x normal) ${o.description?.slice(0, 160) || ""}`).join("\n"),
    bank: bank.slice(-40).map((b) => "- " + b.hook).join("\n") || "(empty)" }), {
    schema: { type: "object", required: ["hooks"], properties: { hooks: { type: "array", items: { type: "object", required: ["hook", "type", "sourceTitle", "topic"],
      properties: { hook: { type: "string" }, type: { type: "string" }, sourceTitle: { type: "string" }, topic: { type: "string", description: "the underlying topic, 2-6 words" } } } } } } });
  const add = r.hooks.map((h) => { const o = s.outliers.find((x) => x.title === h.sourceTitle) || {}; return { ...h, views: o.views, multiple: o.multiple, added: s.date }; });
  hookBank.set([...bank, ...add]);
  const map = contentMap.get();
  for (const h of add) if (!map.some((m) => m.topic.toLowerCase() === h.topic.toLowerCase()))
    map.push({ topic: h.topic, status: "proven", proof: `${h.sourceTitle} (${h.multiple}x)`, added: s.date });
  contentMap.set(map);
  s.note(`hooks: +${add.length} hooks in the bank (${bank.length + add.length} total)`);
}

// 3. STRATEGY: content map + lessons + outliers -> today's topic
export async function strategy(s) {
  const map = contentMap.get();
  const r = await ask(prompt("strategy", { channel: cfg().channel, niche: cfg().niche, audience: cfg().audience,
    map: map.map((m) => `- [${m.status}] ${m.topic}${m.proof ? " | proof: " + m.proof : ""}`).join("\n"),
    lessons: lessons.get().map((l) => "- " + l.lesson).join("\n") || "(none yet)",
    outliers: (s.outliers || []).map((o) => `- ${o.title} (${o.multiple}x)`).join("\n") || "(no research today)", ours: ourPerformance() }), {
    schema: { type: "object", required: ["topic", "angle", "twist", "why"], properties: { topic: { type: "string" }, angle: { type: "string" }, twist: { type: "string" }, why: { type: "string" } } } });
  s.topic = r;
  const m = map.find((x) => x.topic.toLowerCase() === r.topic.toLowerCase());
  if (m) m.status = "today"; else map.push({ topic: r.topic, status: "today", added: s.date });
  contentMap.set(map);
  s.note(`strategy: "${r.topic}" because ${r.why}`);
}

// 4 + 5. SCRIPT -> FACT CHECK loop (a flagged claim sends it back for a rewrite)
export async function script(s, feedback = "") {
  const bank = hookBank.get();
  const language = s.language || cfg().language || "en";
  const defaultHook = language.startsWith("hi")
    ? "आप इसे रोज़ इस्तेमाल करते हैं, पर क्या आपने कभी सोचा है यह काम कैसे करता है?"
    : "You do this every day. So why does nobody know how it works?";
  const hook = feedback && s.script ? { hook: s.script.hook, type: s.script.hookType }
    : bank.length ? [...bank].sort((a, b) => (b.multiple || 0) - (a.multiple || 0))[Math.floor(Math.random() * Math.min(5, bank.length))]
    : { hook: defaultHook, type: "Question" };
  const c = cfg().script;
  const r = await ask(prompt("script", { channel: cfg().channel, languageInstruction: langInstruction(language), topic: s.topic.topic, angle: s.topic.angle, twist: s.topic.twist,
    hook: hook.hook, hookType: hook.type, ...c, lessons: lessons.get().map((l) => "- " + l.lesson).join("\n") || "(none yet)",
    feedback: feedback ? `\nREVISION. Here is the last draft (title: "${s.script.title}"):\n${shown(s.script.lines)}\n\nThe fact checker flagged these claims:\n${feedback}\n\nRewrite ONLY the flagged lines so every factual claim is accurate, conservative, and matches the suggested fix. Remove any unverified numbers, dates, or invented visual details. Keep the exact title "${s.script.title}" and slug "${s.script.slug}", and stay within ${c.maxWords} words.` : "" }), {
    schema: { type: "object", required: ["slug", "title", "lines"], properties: { slug: { type: "string", description: "kebab-case, 2-3 words" },
      title: { type: "string", description: "the question the video answers" }, lines: { type: "array", items: { type: "string" } } } } });
  const cleanSlug = (v) => String(v || "episode").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "episode";
  s.script = feedback && s.script
    ? { slug: cleanSlug(s.script.slug), title: s.script.title, lines: r.lines, hook: hook.hook, hookType: hook.type }
    : { ...r, slug: cleanSlug(r.slug), hook: hook.hook, hookType: hook.type };
  s.note(`script: "${r.title}", ${r.lines.length} lines, ${words(r.lines)} words (hook type ${hook.type})`);
}

export async function factcheck(s) {
  for (let round = 0; ; round++) {
    const r = await verifyScript(s.script.lines, { topicHint: s.topic?.topic || s.script?.title || "" });
    s.factcheck = r;
    const major = r.flags.filter((f) => f.severity === "major");
    if (r.flags.length && !major.length) s.note(`factcheck: ${r.flags.length} minor nitpick(s) only: ${r.flags.map((f) => f.problem).join(" | ").slice(0, 200)}`);
    if (!major.length) return s.note(`factcheck: passed (${r.sources.length} sources)`);
    r.flags = major;
    s.note(`factcheck: ${r.flags.length} claim(s) flagged: ${r.flags.map((f) => f.problem).join(" | ").slice(0, 300)}`);
    if (round >= cfg().script.maxRewrites) throw new Error("factcheck still failing after rewrites; check data/runs/" + s.date + ".json");
    await script(s, r.flags.map((f) => `- "${f.line}": ${f.problem} -> use: ${f.fix}`).join("\n"));
  }
}

// 6. STYLE: rotate the looks so the analytics agent can compare them later
export function style(s) {
  const st = cfg().styles, used = posted.get().slice(-st.length).map((p) => p.style);
  s.style = st.find((x) => !used.includes(x.name)) || st[0];
  s.note(`style: ${s.style.name}`);
}

// 7. VIDEO: self-contained local TTS + visual asset engine + FFmpeg 9.1 render
export async function video(s) {
  const S = readJSON(scriptsPath(), {});
  if (!s.episode) {
    const nums = Object.keys(S).map((k) => parseInt(k.slice(1), 10)).filter(Number.isFinite);
    const n = (nums.length ? Math.max(...nums) : 0) + 1;
    s.episode = "e" + String(n).padStart(2, "0");
  }
  const conf = cfg();
  const language = s.language || conf.language || "en";
  const aspect = s.aspect || conf.video?.aspect || "9:16";
  S[s.episode] = { slug: s.script.slug, title: s.script.title, lines: s.script.lines, language, aspect };
  writeJSON(scriptsPath(), S);
  s.note(`video: building ${s.episode} locally (${language}, ${aspect}, style=${s.style?.name || "box-world"})...`);

  const organized = useOrganizedBundle();
  const build = await buildEpisodeVideo({
    episode: s.episode,
    slug: s.script.slug,
    title: s.script.title,
    lines: s.script.lines,
    outRoot: outDir(),
    workRoot: organized ? resolveRenderTempDir(getActiveChannel()) : undefined,
    organizeByVideo: organized,
    language,
    voice: conf.video?.voice?.[language] || (typeof conf.video?.voice === "string" ? conf.video.voice : undefined),
    aspect,
    styleFlags: s.style?.flags || {},
    ttsProvider: conf.video?.ttsProvider || "say",
  });

  s.outputDir = build.outputDir;
  s.videoFile = build.videoFile;
  s.coverFile = build.coverFile;
  s.sheetFile = build.sheetFile;
  s.timingFile = build.timingFile;
  s.srtFile = build.srtPath;
  s.vttFile = build.vttPath;
  s.buildMeta = {
    duration: build.duration,
    width: build.width,
    height: build.height,
    voice: build.voice,
    scenePaths: build.scenePaths,
    specs: build.specs,
  };
  s.note(`video: ${s.episode} built (${build.duration.toFixed(1)}s, ${build.width}x${build.height}, voice=${build.voice})`);
}

// 8. FRAME CHECK: deterministic FFmpeg/ffprobe/image QA + local Qwen spec verification
export async function framecheck(s) {
  const qa = await runVideoQA({
    videoFile: s.videoFile,
    sheetFile: s.sheetFile,
    scenePaths: s.buildMeta?.scenePaths || [],
    specs: s.buildMeta?.specs || [],
    expectedWidth: s.buildMeta?.width,
    expectedHeight: s.buildMeta?.height,
    expectedDuration: s.buildMeta?.duration,
    useLLM: true,
  });
  s.qa = qa;
  if (s.outputDir) {
    writeJSON(join(s.outputDir, "qa-report.json"), {
      episode: s.episode,
      checkedAt: new Date().toISOString(),
      ...qa,
    });
  }
  if (!qa.pass) {
    throw new Error(`framecheck failed: ${qa.issues.join("; ")}`);
  }
  s.frameChecked = true;
  s.save();
  s.note(`framecheck: passed (${qa.probe.width}x${qa.probe.height}, ${qa.probe.duration.toFixed(1)}s, audio ${qa.audio.meanDb ?? "?"}dB, ${(statSync(s.videoFile).size / 1e6).toFixed(2)} MB)`);
}

// 9. COVER + CAPTION: title, description, tags, pinned comment, best frame as cover
export async function cover(s) {
  const language = s.language || cfg().language || "en";
  const r = await ask(prompt("caption", { channel: cfg().channel, languageInstruction: langInstruction(language), script: shown(s.script.lines),
    pastTitles: posted.get().slice(-6).map((p) => p.title).join(" / ") || "(none)",
    guide: cfg().reply.guideLink ? `. End it with: Comment "${cfg().reply.guideKeyword}" and I'll send you the guide.` : "" }), {
    schema: { type: "object", required: ["title", "description", "tags", "coverLine", "pinnedComment"], properties: { title: { type: "string" }, description: { type: "string" },
      tags: { type: "array", items: { type: "string" } }, coverLine: { type: "integer" }, pinnedComment: { type: "string" } } } });
  s.meta = r;
  try {
    const tm = readJSON(s.timingFile || join(outDir(), "episodes", s.episode, "timing.json"), null);
    const ln = tm?.lines?.[Math.min(Math.max(0, r.coverLine), (tm?.lines?.length || 1) - 1)];
    const ts = ln ? (ln.start + ln.end) / 2 : 1.0;
    s.coverFile = join(s.outputDir || outDir(), `${s.episode}-cover.jpg`);
    extractCoverFrame(s.videoFile, s.coverFile, ts);
  } catch (e) { s.note("cover: frame extraction failed (" + e.message.slice(0, 80) + "), continuing without"); }
  if (s.outputDir) {
    writeJSON(join(s.outputDir, "metadata.json"), {
      episode: s.episode,
      slug: s.script?.slug,
      language,
      aspect: s.aspect || cfg().video?.aspect || "9:16",
      ...r,
      videoFile: s.videoFile,
      coverFile: s.coverFile,
      sheetFile: s.sheetFile,
      srtFile: s.srtFile,
      vttFile: s.vttFile,
      updatedAt: new Date().toISOString(),
    });
  }
  s.note(`cover+caption: "${r.title}"`);
}

// 10. APPROVAL: "Today's reel is ready. Post it at 7pm?" -> you tap yes
export async function approval(s) {
  const channelId = getActiveChannel();
  if (!cfg().publish.requireApproval) return (s.approved = true);
  if (!s.asked) {
    await tg.askApproval(s.episode, { video: s.videoFile, cover: s.coverFile,
      text: `[${cfg().channel}] Today's video is ready: ${s.meta.title}\nPosts at ${cfg().publish.postTime}. Approve?\n\nHook: ${s.script.lines[0]}\nFact check: ${s.factcheck && !s.factcheck.flags.some((f) => f.severity === "major") ? `passed (${s.factcheck.sources.length} sources)` : "see log"}` }, { channelId });
    s.asked = true; s.save();
  }
  const v = await tg.checkApproval(s.episode, { channelId });
  if (v === "ok") { s.approved = true; s.rejected = false; s.note("approval: approved"); }
  else if (v === "reject") { s.rejected = true; s.approved = false; s.note("approval: rejected by creator"); }
  else if (v?.startsWith("edit:")) { s.editRequest = v.slice(5); s.note("approval: edit requested: " + s.editRequest); }
  else s.note("approval: still waiting");
}

// 11. PUBLISH: scheduled upload at postTime (YouTube publishes it for us, no 7pm job needed)
// One video per day: the first free day after the last scheduled one, never before publish.notBefore.
export function nextPostTime() {
  const [h, m] = cfg().publish.postTime.split(":").map(Number), d = new Date();
  d.setHours(h, m, 0, 0);
  if (d - Date.now() < 30 * 60000) d.setDate(d.getDate() + 1);
  const nb = cfg().publish.notBefore;
  if (nb) { const x = new Date(nb + "T00:00:00"); x.setHours(h, m, 0, 0); if (x > d) d.setTime(x); }
  const taken = new Set(posted.get().map((p) => new Date(p.postAt).toDateString()));
  while (taken.has(d.toDateString())) d.setDate(d.getDate() + 1);
  return d.toISOString();
}
export async function publish(s) {
  const channelId = getActiveChannel();
  if (cfg().publish.requireApproval && !s.approved) {
    throw new Error("Refusing to publish without explicit creator approval.");
  }
  const at = nextPostTime();
  const language = s.language || cfg().language || "en";
  if (cfg().publish.platforms.includes("youtube") && !yt.hasOAuth(channelId)) {
    // No YouTube login yet: hand-upload pack (video + paste-ready metadata) instead of failing.
    const q = join(outDir(), "upload-queue"); mkdirSync(q, { recursive: true });
    const base = `${s.episode}-${s.script.slug}`;
    copyFileSync(s.videoFile, join(q, base + ".mp4"));
    writeFileSync(join(q, base + ".txt"), `TITLE\n${s.meta.title}\n\nDESCRIPTION\n${s.meta.description}\n\nTAGS\n${s.meta.tags.join(", ")}\n\nPINNED COMMENT\n${s.meta.pinnedComment}\n\nSCHEDULE FOR\n${new Date(at).toLocaleString()}\nMade for kids: ${cfg().publish.madeForKids ? "Yes" : "No"}\n`);
    s.manualUpload = join(q, base + ".mp4");
    s.note(`publish: no YouTube login, so upload by hand: ${s.manualUpload} (title, description and tags in ${base}.txt). Schedule for ${new Date(at).toLocaleString()}`);
  } else if (cfg().publish.platforms.includes("youtube")) {
    const id = await yt.upload(s.videoFile, {
      title: s.meta.title,
      description: s.meta.description,
      tags: s.meta.tags,
      publishAt: at,
      madeForKids: cfg().publish.madeForKids,
      defaultLanguage: language,
      channelId,
    });
    if (s.coverFile && existsSync(s.coverFile)) await yt.setThumbnail(id, s.coverFile, { channelId }).catch(() => {});
    if (s.meta?.pinnedComment) {
      await yt.postTopLevelComment(id, s.meta.pinnedComment, { channelId }).catch((e) =>
        s.note(`publish: pinned comment deferred (${e.message.slice(0, 80)})`)
      );
    }
    s.youtubeId = id;
    s.note(`publish: youtube.com/shorts/${id} scheduled for ${new Date(at).toLocaleString()}`);
  }
  for (const p of cfg().publish.platforms.filter((x) => x !== "youtube")) s.note(`publish: ${p} not connected yet (see SETUP.md), post ${s.videoFile} by hand`);
  posted.set([...posted.get(), { episode: s.episode, title: s.meta.title, topic: s.topic.topic, hook: s.script.lines[0], hookType: s.script.hookType,
    style: s.style.name, youtubeId: s.youtubeId, postAt: at, pinnedComment: s.meta.pinnedComment }]);
  const map = contentMap.get(), m = map.find((x) => x.status === "today" && x.topic.toLowerCase() === s.topic.topic.toLowerCase()) || map.find((x) => x.status === "today");
  if (m) { m.status = "made"; m.episode = s.episode; contentMap.set(map); }
  await tg.notify(s.manualUpload ? `Ready to upload by hand: ${s.meta.title}\n${s.manualUpload}` : `Scheduled: ${s.meta.title} (${new Date(at).toLocaleString()})`, { channelId });
}

// 12. REPLY: answer comments in your voice; keyword comments get the guide link
export async function replies() {
  const channelId = getActiveChannel();
  if (!yt.hasOAuth(channelId)) return console.log("  reply: not signed in to YouTube, skipped");
  const r = cfg().reply, language = cfg().language || "en";
  const draftsPath = join(chDir(), "reply-drafts.json");
  const drafts = readJSON(draftsPath, []);
  for (const p of posted.get().filter((x) => x.youtubeId && new Date(x.postAt) < new Date()).slice(-7)) {
    const fresh = (await yt.commentThreads(p.youtubeId, { channelId })).filter((c) => !c.myReply && !drafts.some((d) => d.id === c.id));
    if (!fresh.length) continue;
    const out = await ask(prompt("reply", { channel: cfg().channel, languageInstruction: langInstruction(language), voice: r.voiceSample, title: p.title,
      guideRule: r.guideLink ? `If a comment contains "${r.guideKeyword}", thank them and give this link: ${r.guideLink}` : "",
      comments: fresh.map((c) => `[${c.id}] ${c.author}: ${c.text}`).join("\n") }), {
      schema: { type: "object", required: ["replies"], properties: { replies: { type: "array", items: { type: "object", required: ["id", "skip", "reply"],
        properties: { id: { type: "string" }, skip: { type: "boolean" }, reply: { type: "string" } } } } } } });
    for (const x of out.replies.filter((y) => !y.skip)) {
      const c = fresh.find((f) => f.id === x.id); if (!c) continue;
      if (r.autoPost) await yt.reply(x.id, x.reply, { channelId });
      drafts.push({ id: x.id, video: p.title, comment: c.text, reply: x.reply, posted: r.autoPost, at: new Date().toISOString() });
    }
    console.log(`  reply: ${p.title}: ${out.replies.filter((y) => !y.skip).length} replies ${r.autoPost ? "posted" : "drafted"}`);
  }
  writeJSON(draftsPath, drafts);
}

// 13 + 14. ANALYTICS after N days -> hit: 3 new hooks to remake it / flop: one lesson -> content map
export async function analytics() {
  const channelId = getActiveChannel();
  const a = cfg().analytics, list = posted.get(), login = yt.hasOAuth(channelId);
  const due = list.filter((p) => !p.checked && Date.now() - new Date(p.postAt) > a.checkAfterDays * 864e5);
  if (!due.length) return console.log("  analytics: nothing due");
  const pub = readJSON(channelStatsPath(), null);
  const recent = login ? await yt.lastUploads((await yt.myChannel({ channelId })).uploads, a.normalOverLast + 5, true, { channelId }) : null;
  const norm = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  for (const p of due) {
    let views, normal, st = null;
    if (login && p.youtubeId) {
      normal = median(recent.filter((v) => v.id !== p.youtubeId).slice(0, a.normalOverLast).map((v) => v.views)) || 1;
      st = await yt.videoAnalytics(p.youtubeId, p.postAt.slice(0, 10), { channelId }).catch(() => null);
      views = st?.views ?? recent.find((v) => v.id === p.youtubeId)?.views;
    } else {
      const v = pub?.shorts.find((x) => norm(x.title) === norm(p.title) || norm(x.title).includes(norm(p.title)));
      if (!v) { console.log(`  analytics: "${p.title}" not found on the channel yet (uploaded?)`); continue; }
      views = v.views;
      normal = median(pub.shorts.filter((x) => x !== v).slice(0, a.normalOverLast).map((x) => x.views)) || 1;
    }
    if (views == null) continue;
    p.stats = st || { views, source: login ? "api" : "public page" }; p.multiple = +(views / normal).toFixed(2); p.checked = new Date().toISOString();
    console.log(`  analytics: "${p.title}" ${views} views = ${p.multiple}x normal`);
    if (p.multiple >= a.hitMultiple) {
      p.result = "hit";
      const S = readJSON(scriptsPath(), {});
      const r = await ask(prompt("remix", { multiple: p.multiple, title: p.title, script: (S[p.episode]?.lines || []).join("\n") }), {
        schema: { type: "object", required: ["hooks"], properties: { hooks: { type: "array", items: { type: "object", required: ["hook", "type"], properties: { hook: { type: "string" }, type: { type: "string" } } } } } } });
      hookBank.set([...hookBank.get(), ...r.hooks.map((h) => ({ ...h, sourceTitle: "OUR HIT: " + p.title, multiple: p.multiple, added: new Date().toISOString().slice(0, 10) }))]);
      contentMap.set([...contentMap.get(), { topic: p.topic + " (remake)", status: "remix", proof: `our ${p.episode} did ${p.multiple}x`, hooks: r.hooks }]);
      await tg.notify(`HIT: ${p.title} = ${p.multiple}x your normal. Queued a remake with 3 new hooks.`, { channelId });
    } else if (p.multiple <= a.flopMultiple) {
      p.result = "flop";
      const r = await ask(prompt("lesson", { multiple: p.multiple, flop: `${p.title} | hook: ${p.hook} (${p.hookType}) | style: ${p.style}`,
        others: list.filter((x) => x.checked && x !== p).slice(-12).map((x) => `${x.title} | ${x.hook} (${x.hookType}) | ${x.multiple}x`).join("\n") || "(no history yet)",
        lessons: lessons.get().map((l) => "- " + l.lesson).join("\n") || "(none)" }), {
        schema: { type: "object", required: ["lesson"], properties: { lesson: { type: "string" } } } });
      lessons.set([...lessons.get(), { lesson: r.lesson, from: p.episode, date: new Date().toISOString().slice(0, 10) }]);
      await tg.notify(`Flop: ${p.title} = ${p.multiple}x. Lesson saved: ${r.lesson}`, { channelId });
    } else p.result = "normal";
  }
  posted.set(list);
}

// Seed the content map from what is already made + the proven topics noted earlier.
export function seed() {
  const map = contentMap.get();
  const S = readJSON(scriptsPath(), {});
  for (const [ep, v] of Object.entries(S)) if (!map.some((m) => m.episode === ep)) map.push({ topic: v.title, status: "made", episode: ep });
  const proven = [["How touchscreens know where you touched", "14M views"], ["How barcodes actually work", "10M"], ["The year 2038 problem", "8.3M"],
    ["Undersea internet cables", "8.3M"], ["How vending machines check coins", "20M"], ["The illegal prime number", "11M"], ["What a USB killer does", "27M"],
    ["How 3D glasses work", "15M"], ["Hidden iPhone features", "34M"]];
  for (const [t, p] of proven) if (!map.some((m) => m.topic === t)) map.push({ topic: t, status: "proven", proof: p + " views on a Short" });
  contentMap.set(map);
  console.log(`content map: ${map.length} topics (${map.filter((m) => m.status === "made").length} made, ${map.filter((m) => m.status === "proven").length} proven)`);
}
