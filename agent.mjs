#!/usr/bin/env node
// ReelCraftAI local-first content agent CLI.
// Usage:
//   node agent.mjs run [--channel <id>] [--lang en|hi] [--aspect 9:16|16:9] [--new]
//   node agent.mjs plan [--channel <id>] [--lang en|hi] [--new]
//   node agent.mjs tick [--channel <id>]
//   node agent.mjs step <name> [--channel <id>]
//   node agent.mjs approve <eNN> | reject <eNN> [--channel <id>]
//   node agent.mjs dashboard [port]
//   node agent.mjs queue [process|list] [--channel <id>]
//   node agent.mjs schedule [--channel <id>] [--dry-run]
//   node agent.mjs health | channels | status | seed | replies | analytics | login | telegram-id

import * as A from "./agents.mjs";
import {
  runState,
  cfg,
  setActiveChannel,
  getActiveChannel,
  listChannels,
  contentMap,
  hookBank,
  lessons,
  posted,
  allRuns,
  currentRunId,
  newRunId,
  withFileLock,
} from "./lib/store.mjs";
import { ask, usageSoFar, checkAI } from "./lib/llm.mjs";
import { availableTtsBackends } from "./lib/video/tts.mjs";
import { enqueueJob, claimNextJob, completeJob, failJob, listJobs } from "./lib/queue.mjs";
import { installSchedule } from "./lib/schedule.mjs";
import { redactSecrets } from "./lib/logger.mjs";
import * as yt from "./lib/youtube.mjs";
import * as tg from "./lib/telegram.mjs";

const PIPE = ["research", "hooks", "strategy", "script", "factcheck", "style", "video", "framecheck", "cover", "approval", "publish"];
const PLAN = PIPE.slice(0, 6);

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) flags[k] = true;
      else {
        flags[k] = next;
        i += 1;
      }
    } else {
      positionals.push(a);
    }
  }
  return { cmd: positionals[0], arg: positionals[1], flags };
}

async function pipeline(steps, id, { language, aspect } = {}) {
  const channelId = getActiveChannel();
  return withFileLock(`pipeline-${channelId}`, async () => {
    const s = runState(id, channelId);
    if (language) s.language = language;
    if (aspect) s.aspect = aspect;
    if (!contentMap.get(channelId).length) A.seed();
    console.log(`Run [${channelId}] ${s.date}${s.done.length ? " (resuming after " + s.done.at(-1) + ")" : ""}`);

    for (const step of steps) {
      if (s.done.includes(step)) continue;
      console.log(`> ${step}`);
      s.current = step;
      s.failed = null;
      s.save();
      try {
        await A[step](s);
        s.current = null;
      } catch (e) {
        s.current = null;
        s.failed = step;
        const msg = redactSecrets(e.message);
        s.note(`${step} FAILED: ${msg}`);
        await tg.notify(`[${cfg().channel}] Stopped at "${step}": ${msg.slice(0, 300)}`, { channelId }).catch(() => {});
        process.exitCode = 1;
        return s;
      }
      if (step === "approval" && !s.approved) {
        s.save();
        if (s.rejected) return s;
        if (s.editRequest) await applyEdit(s);
        return s;
      }
      s.mark(step);
    }

    const u = usageSoFar();
    console.log(`Done. Local Ollama (${u.model}) usage: ${u.calls} calls, ${u.evalTokens} output tokens, $0.00 API cost.`);
    return s;
  });
}

async function applyEdit(s) {
  const note = s.editRequest;
  s.editRequest = null;
  s.asked = false;
  s.frameChecked = false;
  s.save();
  const revised = await ask(
    `The creator requested this edit to episode ${s.episode} ("${s.script.title}"):\n"${note}"\n\n` +
      `Current script lines:\n${s.script.lines.map((l, i) => `${i}: ${l}`).join("\n")}\n\n` +
      `Return the updated title and lines incorporating the creator's requested edit cleanly while keeping the same concise format.`,
    {
      system: "You are a precise script editor. Return JSON only.",
      schema: {
        type: "object",
        required: ["title", "lines"],
        properties: {
          title: { type: "string" },
          lines: { type: "array", items: { type: "string" } },
        },
      },
    }
  );
  s.script.title = revised.title;
  s.script.lines = revised.lines;
  s.save();
  await A.video(s);
  await A.framecheck(s);
  await A.cover(s);
  s.note("edit applied and re-rendered locally, asking again");
  await A.approval(s);
}

async function processQueue(channelId) {
  let processed = 0;
  while (true) {
    const job = await claimNextJob(channelId);
    if (!job) break;
    processed += 1;
    try {
      if (job.type === "run") {
        await pipeline(PIPE, job.runId || currentRunId(channelId), job.payload || {});
      } else if (job.type === "plan") {
        await pipeline(PLAN, job.runId || currentRunId(channelId), job.payload || {});
      } else if (job.type === "step" && job.step && A[job.step]) {
        const s = runState(job.runId || currentRunId(channelId), channelId);
        await A[job.step](s);
        s.mark(job.step);
      } else {
        throw new Error(`Unsupported job type "${job.type}"`);
      }
      await completeJob(job.id, channelId);
      console.log(`Queue job ${job.id} completed.`);
    } catch (e) {
      const updated = await failJob(job.id, e, { channelId });
      console.log(`Queue job ${job.id} ${updated?.status}: ${redactSecrets(e.message)}`);
    }
  }
  if (!processed) console.log("Queue: no due jobs.");
}

const { cmd, arg, flags } = parseArgs(process.argv.slice(2));
const channelId = setActiveChannel(flags.channel || "default");
const overrides = {
  ...(flags.lang ? { language: String(flags.lang) } : {}),
  ...(flags.aspect ? { aspect: String(flags.aspect) } : {}),
};

switch (cmd) {
  case "run":
    await pipeline(PIPE, flags.new ? newRunId(channelId) : currentRunId(channelId), overrides);
    break;

  case "plan": {
    const s = await pipeline(PLAN, flags.new ? newRunId(channelId) : currentRunId(channelId), overrides);
    if (s.script) {
      console.log("\n" + s.script.title + "\n" + s.script.lines.map((l, i) => `${i}: ${l}`).join("\n"));
    }
    break;
  }

  case "tick": {
    for (const f of allRuns(channelId).slice(-6)) {
      const id = f.replace(".json", "");
      const s = runState(id, channelId);
      if (Date.now() - new Date(s.date.slice(0, 10)) < 3 * 864e5 && s.done.includes("cover") && !s.done.includes("publish") && !s.rejected) {
        await pipeline(PIPE, id, overrides);
      }
    }
    await processQueue(channelId);
    await A.replies().catch((e) => console.log("  reply failed: " + redactSecrets(e.message)));
    await A.analytics().catch((e) => console.log("  analytics failed: " + redactSecrets(e.message)));
    break;
  }

  case "step": {
    if (!arg || !A[arg]) {
      console.error(`Unknown step "${arg}". Valid steps: ${PIPE.join(", ")}`);
      process.exitCode = 1;
      break;
    }
    const s = runState(currentRunId(channelId), channelId);
    if (overrides.language) s.language = overrides.language;
    if (overrides.aspect) s.aspect = overrides.aspect;
    s.current = arg;
    s.failed = null;
    s.save();
    try {
      await A[arg](s);
      s.current = null;
      s.mark(arg);
    } catch (e) {
      s.current = null;
      s.failed = arg;
      s.note(`${arg} FAILED: ${redactSecrets(e.message)}`);
      process.exitCode = 1;
    }
    break;
  }

  case "dashboard":
    (await import("./lib/dashboard.mjs")).serve(Number(arg) || 4777);
    break;

  case "approve":
    tg.approveLocal(arg, { channelId });
    console.log(`Approved ${arg} [${channelId}]. Run 'node agent.mjs tick${channelId !== "default" ? " --channel " + channelId : ""}' to publish.`);
    break;

  case "reject":
    tg.rejectLocal(arg, { channelId });
    console.log(`Rejected ${arg} [${channelId}].`);
    break;

  case "queue": {
    if (arg === "enqueue") {
      const job = await enqueueJob({ type: flags.type || "run", channelId, payload: overrides });
      console.log(`Enqueued ${job.id} (${job.type}) for [${channelId}]`);
    } else if (arg === "process") {
      await processQueue(channelId);
    } else {
      console.log(JSON.stringify(await listJobs(channelId), null, 2));
    }
    break;
  }

  case "replies":
    await A.replies();
    break;

  case "analytics":
    await A.analytics();
    break;

  case "seed":
    A.seed();
    break;

  case "login":
    await yt.login({ channelId });
    break;

  case "telegram-id": {
    const token = process.env.TELEGRAM_BOT_TOKEN;
    if (!token) {
      console.log("Set TELEGRAM_BOT_TOKEN in .env first.");
      process.exitCode = 1;
      break;
    }
    const r = await (await fetch(`https://api.telegram.org/bot${token}/getUpdates`)).json();
    const ids = [...new Set((r.result || []).map((u) => u.message?.chat?.id).filter(Boolean))];
    console.log(ids.length ? "Put this in .env as TELEGRAM_CHAT_ID=" + ids[0] : "Send your bot any message on Telegram first, then run this again.");
    break;
  }

  case "channels": {
    for (const ch of listChannels()) {
      const c = cfg(ch);
      console.log(`- ${ch}: "${c.channel}" | lang=${c.language || "en"} | aspect=${c.video?.aspect || "9:16"} | niche=${c.niche}`);
    }
    break;
  }

  case "health": {
    const ai = await checkAI().catch((e) => ({ ok: false, error: e.message }));
    const tts = availableTtsBackends();
    console.log(JSON.stringify({ ai, tts, platform: process.platform, channels: listChannels() }, null, 2));
    if (!ai.ok) process.exitCode = 1;
    break;
  }

  case "status": {
    const m = contentMap.get(channelId);
    console.log(`Channel: ${channelId} (${cfg(channelId).channel}) | Lang: ${cfg(channelId).language || "en"} | Aspect: ${cfg(channelId).video?.aspect || "9:16"}`);
    console.log(`Hook bank: ${hookBank.get(channelId).length} | Content map: ${m.length} (${m.filter((x) => x.status === "proven").length} proven, ${m.filter((x) => x.status === "made").length} made) | Lessons: ${lessons.get(channelId).length} | Posted: ${posted.get(channelId).length}`);
    console.log(`Keys: YouTube API ${yt.hasKey({ channelId }) ? "yes" : "NO"} | YouTube login ${yt.hasOAuth(channelId) ? "yes" : "NO"} | Telegram ${tg.hasTelegram({ channelId }) ? "yes" : "NO"}`);
    const last = allRuns(channelId).at(-1);
    if (last) {
      const s = runState(last.replace(".json", ""), channelId);
      console.log(`Last run ${s.date}: done ${s.done.join(" > ") || "-"}\n` + s.log.slice(-8).join("\n"));
    }
    break;
  }

  case "schedule": {
    const res = installSchedule({ channelId, dryRun: Boolean(flags["dry-run"]) });
    console.log("Schedule configured:", JSON.stringify(res, null, 2));
    break;
  }

  default:
    console.log(
      "Commands: run | plan | tick | dashboard | step <name> | approve <eNN> | reject <eNN> | queue [list|enqueue|process] | schedule | health | channels | status | seed | replies | analytics | login | telegram-id"
    );
}
