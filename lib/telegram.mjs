// Telegram approval bot + local file approval fallback.
// Persists update polling offsets to disk so restarts never replay stale approvals or edits.

import { readFileSync, existsSync, writeFileSync, mkdirSync, statSync, openAsBlob } from "node:fs";
import { join } from "node:path";
import { DATA, readJSON, writeJSON } from "./store.mjs";

function resolveTelegramCreds({ channelId = "default", botToken, chatId } = {}) {
  const prefix = channelId && channelId !== "default" ? `${channelId.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_` : "";
  const token = botToken || (prefix && process.env[prefix + "TELEGRAM_BOT_TOKEN"]) || process.env.TELEGRAM_BOT_TOKEN || "";
  const chat = chatId || (prefix && process.env[prefix + "TELEGRAM_CHAT_ID"]) || process.env.TELEGRAM_CHAT_ID || "";
  const offsetPath =
    !channelId || channelId === "default"
      ? join(DATA, "telegram-offset.json")
      : join(DATA, "channels", channelId, "telegram-offset.json");
  const approvalsDir =
    !channelId || channelId === "default"
      ? join(DATA, "approvals")
      : join(DATA, "channels", channelId, "approvals");
  return { token, chat, offsetPath, approvalsDir };
}

export const hasTelegram = (opts = {}) => {
  const c = resolveTelegramCreds(opts);
  return Boolean(c.token && c.chat);
};

async function api(method, body, opts = {}, timeoutMs = 60_000) {
  const { token } = resolveTelegramCreds(opts);
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN is not configured.");
  const isForm = body instanceof FormData;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      body: isForm ? body : JSON.stringify(body),
      headers: isForm ? {} : { "Content-Type": "application/json" },
      signal: controller.signal,
    });
    const j = await r.json();
    if (!j.ok) throw new Error(`telegram ${method}: ${j.description || r.status}`);
    return j.result;
  } finally {
    clearTimeout(timer);
  }
}

export async function notify(text, opts = {}) {
  const { chat } = resolveTelegramCreds(opts);
  if (hasTelegram(opts)) {
    await api("sendMessage", { chat_id: chat, text: String(text || "").slice(0, 4000) }, opts);
  } else {
    console.log("  [notify] " + text);
  }
}

// Telegram bots can send files up to 50 MB; larger videos get the cover + local path instead.
export async function askApproval(ep, { text, video, cover }, opts = {}) {
  const { chat, approvalsDir } = resolveTelegramCreds(opts);
  const keyboard = {
    inline_keyboard: [
      [
        { text: "✅ Approve", callback_data: `ok:${ep}` },
        { text: "✏️ Edit", callback_data: `edit:${ep}` },
        { text: "❌ Reject", callback_data: `reject:${ep}` },
      ],
    ],
  };

  if (!hasTelegram(opts)) {
    mkdirSync(approvalsDir, { recursive: true });
    writeFileSync(
      join(approvalsDir, ep + ".txt"),
      `PENDING\n${text}\nVideo: ${video}\n\nTo approve: node agent.mjs approve ${ep}\n`
    );
    console.log(`  Waiting for approval. Watch ${video} then run: node agent.mjs approve ${ep}`);
    return;
  }

  const fd = new FormData();
  fd.set("chat_id", chat);
  fd.set("caption", String(text || "").slice(0, 1000));
  fd.set("reply_markup", JSON.stringify(keyboard));

  const small = video && existsSync(video) && statSync(video).size < 49e6;
  if (small) {
    fd.set("video", await openAsBlob(video, { type: "video/mp4" }), ep + ".mp4");
    await api("sendVideo", fd, opts, 120_000);
  } else if (cover && existsSync(cover)) {
    fd.set("photo", await openAsBlob(cover, { type: "image/jpeg" }), ep + ".jpg");
    await api("sendPhoto", fd, opts, 60_000);
  } else {
    await api("sendMessage", { chat_id: chat, text: String(text || "").slice(0, 4000), reply_markup: keyboard }, opts);
  }
}

/**
 * Poll Telegram updates using persistent offset.
 * Returns "ok" | "reject" | "edit:<your note>" | null (still waiting).
 */
export async function checkApproval(ep, opts = {}) {
  const { chat, offsetPath, approvalsDir } = resolveTelegramCreds(opts);
  const local = join(approvalsDir, ep + ".txt");
  if (existsSync(local)) {
    const content = readFileSync(local, "utf8");
    if (/^APPROVED/.test(content)) return "ok";
    if (/^REJECTED/.test(content)) return "reject";
  }
  if (!hasTelegram(opts)) return null;

  const state = readJSON(offsetPath, { offset: 0, awaitingEditFor: null });
  const ups = await api("getUpdates", { offset: state.offset || 0, timeout: 0 }, opts);
  let verdict = null;
  let nextOffset = state.offset || 0;
  let awaitingEditFor = state.awaitingEditFor || null;

  for (const u of ups) {
    nextOffset = Math.max(nextOffset, u.update_id + 1);

    if (u.callback_query) {
      const cbChatId = u.callback_query.message?.chat?.id;
      if (cbChatId && String(cbChatId) !== String(chat)) continue;

      if (u.callback_query.data === `ok:${ep}`) {
        verdict = "ok";
        awaitingEditFor = null;
        await api("answerCallbackQuery", { callback_query_id: u.callback_query.id, text: "Approved!" }, opts);
      } else if (u.callback_query.data === `reject:${ep}`) {
        verdict = "reject";
        awaitingEditFor = null;
        await api("answerCallbackQuery", { callback_query_id: u.callback_query.id, text: "Rejected." }, opts);
      } else if (u.callback_query.data === `edit:${ep}`) {
        awaitingEditFor = ep;
        await api("answerCallbackQuery", { callback_query_id: u.callback_query.id, text: "Send edit instructions." }, opts);
        await notify(`Reply with what to change for ${ep}:`, opts);
      }
    }

    if (
      u.message?.text &&
      String(u.message.chat?.id) === String(chat) &&
      !u.message.text.startsWith("/") &&
      (!awaitingEditFor || awaitingEditFor === ep)
    ) {
      verdict = "edit:" + u.message.text.trim();
      awaitingEditFor = null;
    }
  }

  writeJSON(offsetPath, { offset: nextOffset, awaitingEditFor, updatedAt: new Date().toISOString() });
  return verdict;
}

export function approveLocal(ep, opts = {}) {
  const { approvalsDir } = resolveTelegramCreds(opts);
  mkdirSync(approvalsDir, { recursive: true });
  writeFileSync(join(approvalsDir, ep + ".txt"), "APPROVED " + new Date().toISOString());
}

export function rejectLocal(ep, opts = {}) {
  const { approvalsDir } = resolveTelegramCreds(opts);
  mkdirSync(approvalsDir, { recursive: true });
  writeFileSync(join(approvalsDir, ep + ".txt"), "REJECTED " + new Date().toISOString());
}
