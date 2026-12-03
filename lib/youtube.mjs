// YouTube Data API v3 (public research via YT_API_KEY) + OAuth2 (channel upload, comments, analytics).
// Supports per-channel credentials/tokens, cross-platform OAuth login, streaming upload, and language metadata.

import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { readFileSync, statSync, openAsBlob } from "node:fs";
import { join } from "node:path";
import { DATA, readJSON, writeJSON } from "./store.mjs";
import { openBrowser } from "./platform.mjs";

const API = "https://www.googleapis.com/youtube/v3";
const SCOPES = [
  "https://www.googleapis.com/auth/youtube.upload",
  "https://www.googleapis.com/auth/youtube.force-ssl",
  "https://www.googleapis.com/auth/yt-analytics.readonly",
].join(" ");

export function tokenPathFor(channelId = "default") {
  if (!channelId || channelId === "default") return join(DATA, "youtube-token.json");
  return join(DATA, "channels", channelId, "youtube-token.json");
}

function resolveCreds({ channelId = "default", apiKey, clientId, clientSecret } = {}) {
  const prefix = channelId && channelId !== "default" ? `${channelId.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_` : "";
  return {
    apiKey: apiKey || (prefix && process.env[prefix + "YT_API_KEY"]) || process.env.YT_API_KEY || "",
    clientId: clientId || (prefix && process.env[prefix + "YT_CLIENT_ID"]) || process.env.YT_CLIENT_ID || "",
    clientSecret: clientSecret || (prefix && process.env[prefix + "YT_CLIENT_SECRET"]) || process.env.YT_CLIENT_SECRET || "",
    tokenPath: tokenPathFor(channelId),
  };
}

export const hasKey = (opts) => !!resolveCreds(opts).apiKey;
export const hasOAuth = (channelId = "default") => !!readJSON(tokenPathFor(channelId), null)?.refresh_token;

async function fetchJson(url, opts = {}, timeoutMs = 30_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const r = await fetch(url, { ...opts, signal: controller.signal });
    const text = await r.text();
    let j = {};
    try {
      j = JSON.parse(text);
    } catch {
      j = { raw: text };
    }
    return { r, j };
  } finally {
    clearTimeout(timer);
  }
}

async function get(path, params, auth = false, opts = {}) {
  const u = new URL(path.startsWith("http") ? path : API + path);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const headers = {};
  if (auth) {
    headers.Authorization = "Bearer " + (await accessToken(opts));
  } else {
    const key = resolveCreds(opts).apiKey;
    if (!key) throw new Error("YT_API_KEY is not configured.");
    u.searchParams.set("key", key);
  }
  const { r, j } = await fetchJson(u, { headers });
  if (!r.ok) throw new Error(`YouTube ${path}: ${j.error?.message || r.status}`);
  return j;
}

// ---------- public research ----------
export async function channelByHandle(handle, opts = {}) {
  const j = await get("/channels", { part: "snippet,contentDetails,statistics", forHandle: handle.replace(/^@/, "") }, false, opts);
  const c = j.items?.[0];
  if (!c) throw new Error("channel not found: " + handle);
  return { id: c.id, title: c.snippet.title, uploads: c.contentDetails.relatedPlaylists.uploads, subs: +c.statistics.subscriberCount };
}

const secs = (iso) => {
  const m = String(iso || "").match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/) || [];
  return (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0);
};

export async function videoStats(ids, auth = false, opts = {}) {
  const out = [];
  for (let i = 0; i < ids.length; i += 50) {
    const j = await get("/videos", { part: "snippet,statistics,contentDetails", id: ids.slice(i, i + 50).join(",") }, auth, opts);
    for (const v of j.items || []) {
      out.push({
        id: v.id,
        title: v.snippet.title,
        description: v.snippet.description?.slice(0, 400),
        published: v.snippet.publishedAt,
        seconds: secs(v.contentDetails.duration),
        views: +v.statistics.viewCount || 0,
        likes: +v.statistics.likeCount || 0,
        comments: +v.statistics.commentCount || 0,
      });
    }
  }
  return out;
}

export async function lastUploads(playlistId, n = 30, auth = false, opts = {}) {
  const j = await get("/playlistItems", { part: "contentDetails", playlistId, maxResults: Math.min(n, 50) }, auth, opts);
  const ids = (j.items || []).map((i) => i.contentDetails.videoId);
  return ids.length ? videoStats(ids, auth, opts) : [];
}

// ---------- OAuth (one-time: node agent.mjs login [--channel <id>]) ----------
export async function login(opts = {}) {
  const { clientId, clientSecret, tokenPath } = resolveCreds(opts);
  if (!clientId || !clientSecret) {
    throw new Error("Set YT_CLIENT_ID and YT_CLIENT_SECRET in .env first (see SETUP.md).");
  }
  const port = 53682;
  const redirect = `http://127.0.0.1:${port}/`;
  const state = randomBytes(16).toString("hex");
  const url =
    "https://accounts.google.com/o/oauth2/v2/auth?" +
    new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirect,
      response_type: "code",
      scope: SCOPES,
      access_type: "offline",
      prompt: "consent",
      state,
    });

  const code = await new Promise((resolve, reject) => {
    let settled = false;
    const srv = createServer((req, res) => {
      const u = new URL(req.url, redirect);
      const err = u.searchParams.get("error");
      const gotState = u.searchParams.get("state");
      const c = u.searchParams.get("code");

      if (err) {
        res.writeHead(400, { "Content-Type": "text/plain" });
        res.end("OAuth failed: " + err);
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          srv.close();
          reject(new Error("YouTube OAuth denied: " + err));
        }
        return;
      }

      if (c) {
        if (gotState !== state) {
          res.writeHead(400, { "Content-Type": "text/plain" });
          res.end("Invalid OAuth state.");
          return;
        }
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end("Signed in to YouTube. You can close this tab.");
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          srv.close();
          resolve(c);
        }
        return;
      }

      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("Waiting for Google OAuth callback...");
    });

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        srv.close();
        reject(new Error("YouTube OAuth login timed out after 5 minutes."));
      }
    }, 300_000);

    srv.listen(port, "127.0.0.1", () => {
      console.log("Opening Google sign-in in your browser...\n" + url);
      openBrowser(url);
    });
  });

  const { r, j: t } = await fetchJson("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirect,
      grant_type: "authorization_code",
    }),
  });
  if (!r.ok || !t.refresh_token) {
    throw new Error(`OAuth token exchange failed: ${t.error_description || t.error || r.status}`);
  }
  writeJSON(tokenPath, { ...t, expires_at: Date.now() + t.expires_in * 1000 });
  console.log(`Saved YouTube login to ${tokenPath}`);
}

async function accessToken(opts = {}) {
  const { clientId, clientSecret, tokenPath } = resolveCreds(opts);
  const t = readJSON(tokenPath, null);
  if (!t?.refresh_token) throw new Error("Not signed in to YouTube. Run: node agent.mjs login");
  if (t.expires_at > Date.now() + 60_000) return t.access_token;
  const { r, j: n } = await fetchJson("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      refresh_token: t.refresh_token,
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: "refresh_token",
    }),
  });
  if (!r.ok || !n.access_token) {
    throw new Error(`YouTube token refresh failed: ${n.error_description || n.error || r.status}`);
  }
  writeJSON(tokenPath, { ...t, access_token: n.access_token, expires_at: Date.now() + n.expires_in * 1000 });
  return n.access_token;
}

export async function myChannel(opts = {}) {
  const j = await get("/channels", { part: "snippet,contentDetails", mine: "true" }, true, opts);
  const c = j.items?.[0];
  if (!c) throw new Error("Authenticated Google account has no YouTube channel.");
  return { id: c.id, title: c.snippet.title, uploads: c.contentDetails.relatedPlaylists.uploads };
}

// Resumable upload with streaming blob body. publishAt (ISO) schedules a private video to publish later.
export async function upload(
  file,
  { title, description, tags = [], publishAt, madeForKids = false, defaultLanguage = "en", defaultAudioLanguage, channelId = "default" }
) {
  const token = await accessToken({ channelId });
  const lang = defaultAudioLanguage || defaultLanguage || "en";
  const meta = {
    snippet: {
      title: String(title || "").slice(0, 100),
      description: String(description || "").slice(0, 5000),
      tags: tags.slice(0, 30),
      categoryId: "28",
      defaultLanguage,
      defaultAudioLanguage: lang,
    },
    status: {
      privacyStatus: "private",
      ...(publishAt ? { publishAt } : {}),
      selfDeclaredMadeForKids: Boolean(madeForKids),
    },
  };

  const size = statSync(file).size;
  const init = await fetch("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      "X-Upload-Content-Type": "video/mp4",
      "X-Upload-Content-Length": String(size),
    },
    body: JSON.stringify(meta),
  });
  if (!init.ok) throw new Error("upload init: " + (await init.text()));

  const uploadUrl = init.headers.get("location");
  if (!uploadUrl) throw new Error("upload init missing resumable Location header");

  const blob = await openAsBlob(file, { type: "video/mp4" });
  const { r, j } = await fetchJson(
    uploadUrl,
    { method: "PUT", headers: { "Content-Type": "video/mp4", "Content-Length": String(size) }, body: blob },
    300_000
  );
  if (!r.ok) throw new Error("upload: " + JSON.stringify(j.error || j));
  return j.id;
}

export async function setThumbnail(videoId, jpgFile, opts = {}) {
  const token = await accessToken(opts);
  const r = await fetch(`https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(videoId)}`, {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "image/jpeg" },
    body: readFileSync(jpgFile),
  });
  if (!r.ok) throw new Error(`thumbnail upload failed (${r.status}): ${await r.text()}`);
  return true;
}

/**
 * Post a top-level comment on an uploaded video (used for pinnedComment text;
 * note YouTube Data API v3 does not support pinning programmatically—pin in Studio if needed).
 */
export async function postTopLevelComment(videoId, text, opts = {}) {
  const token = await accessToken(opts);
  const { r, j } = await fetchJson(API + "/commentThreads?part=snippet", {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({
      snippet: {
        videoId,
        topLevelComment: { snippet: { textOriginal: text } },
      },
    }),
  });
  if (!r.ok) throw new Error("post comment: " + (j.error?.message || r.status));
  return j.id;
}

export async function commentThreads(videoId, opts = {}) {
  const j = await get("/commentThreads", { part: "snippet,replies", videoId, maxResults: 50, order: "time" }, true, opts);
  return (j.items || []).map((t) => ({
    id: t.id,
    text: t.snippet.topLevelComment.snippet.textOriginal,
    author: t.snippet.topLevelComment.snippet.authorDisplayName,
    replies: t.snippet.totalReplyCount,
    myReply: (t.replies?.comments || []).some((c) => c.snippet.authorChannelId?.value === t.snippet.channelId),
  }));
}

export async function reply(parentId, text, opts = {}) {
  const token = await accessToken(opts);
  const r = await fetch(API + "/comments?part=snippet", {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ snippet: { parentId, textOriginal: text } }),
  });
  if (!r.ok) throw new Error("reply: " + (await r.text()));
}

export async function videoAnalytics(videoId, since, opts = {}) {
  const j = await get(
    "https://youtubeanalytics.googleapis.com/v2/reports",
    {
      ids: "channel==MINE",
      startDate: since,
      endDate: new Date().toISOString().slice(0, 10),
      metrics: "views,shares,likes,comments,subscribersGained,averageViewPercentage",
      filters: "video==" + videoId,
    },
    true,
    opts
  );
  const row = j.rows?.[0] || [];
  return Object.fromEntries((j.columnHeaders || []).map((h, i) => [h.name, row[i] ?? 0]));
}
