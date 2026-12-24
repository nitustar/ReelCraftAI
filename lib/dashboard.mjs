// Secured local dashboard server: node agent.mjs dashboard  ->  http://127.0.0.1:4777
// Uses cross-platform browser launch, canonical media confinement to data/, and CSRF token protection on POST routes.

import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { readFileSync, existsSync, statSync, createReadStream, realpathSync } from "node:fs";
import { join, resolve, extname, relative } from "node:path";
import { spawn } from "node:child_process";
import {
  ROOT,
  DATA,
  cfg,
  listChannels,
  channelDataDir,
  resolveVideoOutputDir,
  runState,
  allRuns,
  hookBank,
  contentMap,
  lessons,
  posted,
  readJSON,
  today,
} from "./store.mjs";
import { listJobs } from "./queue.mjs";
import { checkAI } from "./llm.mjs";
import { availableTtsBackends } from "./video/tts.mjs";
import { openBrowser } from "./platform.mjs";
import * as yt from "./youtube.mjs";
import * as tg from "./telegram.mjs";
import { approveLocal, rejectLocal } from "./telegram.mjs";

const MIME = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".mp4": "video/mp4", ".srt": "text/plain; charset=utf-8", ".vtt": "text/vtt; charset=utf-8" };
const running = new Map();
const CSRF_TOKEN = randomBytes(24).toString("hex");

async function state(date, channelId = "default") {
  const chDir = channelDataDir(channelId);
  const runs = allRuns(channelId).map((f) => f.replace(".json", ""));
  const d = date || runs.at(-1) || today();
  const s = runState(d, channelId);
  delete s.save;
  delete s.mark;
  delete s.note;
  const ep = s.episode;
  const sheet = s.sheetFile || (ep && join(chDir, "out/review", ep + ".jpg"));
  const conf = cfg(channelId);
  return {
    channelId,
    channels: listChannels(),
    date: d,
    runs,
    run: s,
    sheet: sheet && existsSync(sheet) ? sheet : null,
    sheetTime: sheet && existsSync(sheet) ? statSync(sheet).mtimeMs : 0,
    hookBank: hookBank.get(channelId),
    contentMap: contentMap.get(channelId),
    lessons: lessons.get(channelId),
    posted: posted.get(channelId),
    queue: await listJobs(channelId),
    replyDrafts: readJSON(join(chDir, "reply-drafts.json"), []),
    discovered: readJSON(join(chDir, "discovered-channels.json"), []),
    keys: { youtubeKey: yt.hasKey({ channelId }), youtubeLogin: yt.hasOAuth(channelId), telegram: tg.hasTelegram({ channelId }) },
    config: {
      mode: conf.research?.mode || "browser",
      channel: conf.channel,
      language: conf.language || "en",
      aspect: conf.video?.aspect || "9:16",
      model: conf.ai?.model || "qwen3.5:4b",
      postTime: conf.publish?.postTime,
      channels: conf.research?.channels || [],
      requireApproval: conf.publish?.requireApproval,
    },
    busy: [...running.keys()],
  };
}

// Strict media path confinement to DATA and configured video output directories only.
export function isAllowedMediaPath(p, baseDir) {
  if (!p || typeof p !== "string") return false;
  try {
    const absReal = realpathSync(resolve(p));
    if (!MIME[extname(absReal).toLowerCase()]) return false;
    const roots = baseDir
      ? [baseDir]
      : [DATA, ...listChannels().map((ch) => resolveVideoOutputDir(ch))];
    return roots.some((rootDir) => {
      if (!existsSync(rootDir)) return false;
      const baseReal = realpathSync(rootDir);
      const rel = relative(baseReal, absReal);
      return rel !== "" && !rel.startsWith("..") && !rel.includes(":");
    });
  } catch {
    return false;
  }
}

function media(req, res, p) {
  if (!isAllowedMediaPath(p) || !existsSync(p)) {
    res.writeHead(404);
    return res.end();
  }
  const size = statSync(p).size;
  const type = MIME[extname(p).toLowerCase()];
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || "");
  if (m) {
    const start = +m[1] || 0;
    const end = m[2] ? +m[2] : size - 1;
    res.writeHead(206, {
      "Content-Type": type,
      "Content-Range": `bytes ${start}-${end}/${size}`,
      "Accept-Ranges": "bytes",
      "Content-Length": end - start + 1,
    });
    return createReadStream(p, { start, end }).pipe(res);
  }
  res.writeHead(200, { "Content-Type": type, "Content-Length": size, "Accept-Ranges": "bytes" });
  createReadStream(p).pipe(res);
}

const COMMANDS = { plan: ["plan"], run: ["run"], tick: ["tick"] };

function isAuthorizedPost(req, port) {
  const token = req.headers["x-reelcraft-token"];
  if (token !== CSRF_TOKEN) return false;
  const origin = req.headers.origin;
  if (origin) {
    const allowed = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);
    if (!allowed.has(origin)) return false;
  }
  return true;
}

export function createDashboardServer(port = 4777) {
  return createServer(async (req, res) => {
    const u = new URL(req.url, `http://127.0.0.1:${port}`);
    const json = (v, code = 200) => {
      res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(v));
    };

    try {
      if (req.method === "GET" && u.pathname === "/") {
        const html = readFileSync(join(ROOT, "lib/dashboard.html"), "utf8").replace(
          "__REELCRAFT_TOKEN__",
          CSRF_TOKEN
        );
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
        return res.end(html);
      }

      if (req.method === "GET" && u.pathname === "/api/state") {
        const ch = u.searchParams.get("channel") || "default";
        if (!listChannels().includes(ch)) return json({ error: "unknown channel" }, 400);
        return json(await state(u.searchParams.get("date"), ch));
      }

      if (req.method === "GET" && u.pathname === "/api/health") {
        const ai = await checkAI().catch((e) => ({ ok: false, error: e.message }));
        return json({ ai, tts: availableTtsBackends(), platform: process.platform, channels: listChannels() });
      }

      if (req.method === "GET" && u.pathname === "/media") {
        return media(req, res, u.searchParams.get("p"));
      }

      if (req.method === "POST" && u.pathname.startsWith("/api/")) {
        if (!isAuthorizedPost(req, port)) {
          return json({ error: "forbidden: missing or invalid CSRF token/origin" }, 403);
        }

        const ch = u.searchParams.get("channel") || "default";
        if (!listChannels().includes(ch)) return json({ error: "unknown channel" }, 400);

        if (u.pathname === "/api/approve") {
          const ep = u.searchParams.get("ep");
          if (!/^e\d+$/.test(ep || "")) return json({ error: "bad episode" }, 400);
          approveLocal(ep, { channelId: ch });
          return json({ ok: true });
        }

        if (u.pathname === "/api/reject") {
          const ep = u.searchParams.get("ep");
          if (!/^e\d+$/.test(ep || "")) return json({ error: "bad episode" }, 400);
          rejectLocal(ep, { channelId: ch });
          return json({ ok: true });
        }

        if (u.pathname === "/api/cmd") {
          const c = u.searchParams.get("c");
          if (!COMMANDS[c]) return json({ error: "unknown command" }, 400);
          const key = `${ch}:${c}`;
          if (running.has(key)) return json({ error: c + " already running for " + ch }, 409);
          const args = [join(ROOT, "agent.mjs"), ...COMMANDS[c], ...(ch !== "default" ? ["--channel", ch] : [])];
          const p = spawn(process.execPath, args, {
            cwd: ROOT,
            windowsHide: true,
            stdio: "ignore",
          });
          running.set(key, p);
          p.on("close", () => running.delete(key));
          return json({ ok: true });
        }
      }

      res.writeHead(404);
      res.end();
    } catch (e) {
      json({ error: e.message }, 500);
    }
  });
}

export function serve(port = 4777) {
  const srv = createDashboardServer(port);
  srv.listen(port, "127.0.0.1", () => {
    const url = `http://127.0.0.1:${port}`;
    console.log(`Dashboard: ${url}  (Ctrl+C to stop)`);
    if (!process.env.NO_OPEN) openBrowser(url);
  });
  return srv;
}

export { CSRF_TOKEN };
