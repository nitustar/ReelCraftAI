// Concurrency-safe, atomic JSON-file database with multi-channel isolation and file locking.

import {
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  statSync,
  openSync,
  closeSync,
  unlinkSync,
} from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { redactSecrets } from "./logger.mjs";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const DATA = join(ROOT, "data");
mkdirSync(join(DATA, "runs"), { recursive: true });

// Load .env without overwriting pre-set environment variables.
const envFile = join(ROOT, ".env");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

export function readJSON(path, fallback) {
  if (!existsSync(path)) return fallback;
  return JSON.parse(readFileSync(path, "utf8"));
}

/**
 * Atomic JSON write using temporary file + renameSync so concurrent readers never observe torn files.
 */
export function writeJSON(path, v) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
  writeFileSync(tmp, JSON.stringify(v, null, 2), "utf8");
  renameSync(tmp, path);
}

/**
 * Cooperative lockfile guard for multi-process safety (e.g., dashboard + tick + scheduled run).
 */
export async function withFileLock(lockName, fn, { timeoutMs = 15_000, staleMs = 120_000 } = {}) {
  const lockDir = join(DATA, "locks");
  mkdirSync(lockDir, { recursive: true });
  const lockPath = join(lockDir, `${lockName.replace(/[^a-z0-9_-]/gi, "_")}.lock`);
  const deadline = Date.now() + timeoutMs;

  while (true) {
    try {
      const fd = openSync(lockPath, "wx");
      writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }));
      closeSync(fd);
      break;
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      try {
        const st = statSync(lockPath);
        if (Date.now() - st.mtimeMs > staleMs) {
          unlinkSync(lockPath);
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for lock "${lockName}"`);
      }
      await new Promise((r) => setTimeout(r, 80));
    }
  }

  try {
    return await fn();
  } finally {
    try {
      unlinkSync(lockPath);
    } catch {
      // already removed
    }
  }
}

let _activeChannel = "default";
const _testChannels = new Map();

export function registerTestChannel(channelId, dataDir, configOverride = {}) {
  _testChannels.set(channelId, { dataDir, configOverride });
  mkdirSync(join(dataDir, "runs"), { recursive: true });
}

export function unregisterTestChannel(channelId) {
  _testChannels.delete(channelId);
  if (_activeChannel === channelId) _activeChannel = "default";
}

export function setActiveChannel(channelId = "default") {
  _activeChannel = String(channelId || "default").trim() || "default";
  mkdirSync(join(channelDataDir(_activeChannel), "runs"), { recursive: true });
  return _activeChannel;
}
export function getActiveChannel() {
  return _activeChannel;
}

export function channelDataDir(channelId = _activeChannel) {
  if (_testChannels.has(channelId)) return _testChannels.get(channelId).dataDir;
  if (!channelId || channelId === "default") return DATA;
  return join(DATA, "channels", channelId);
}

/**
 * Resolve permanent deliverable output root for videos, subtitles, covers, metadata, and QA reports.
 * Preserves macOS `data/out` layout while defaulting Windows to `<ROOT>/generated-videos`.
 */
export function resolveVideoOutputDir(channelId = _activeChannel, { platform = process.platform } = {}) {
  if (_testChannels.has(channelId)) {
    return join(channelDataDir(channelId), "out");
  }
  const envDir = (process.env.REELCRAFT_OUTPUT_DIR || "").trim();
  const cfgDir = (cfg(channelId).video?.outputDir || "").trim();
  const configured = envDir || cfgDir;
  if (configured) {
    const base = resolve(ROOT, configured);
    return channelId && channelId !== "default" ? join(base, channelId) : base;
  }
  if (platform === "win32") {
    const base = join(ROOT, "generated-videos");
    return channelId && channelId !== "default" ? join(base, channelId) : base;
  }
  return join(channelDataDir(channelId), "out");
}

/**
 * Resolve isolated workspace for temporary intermediate render files (outside OS Temp and output dir).
 */
export function resolveRenderTempDir(channelId = _activeChannel) {
  return join(channelDataDir(channelId), "tmp-render");
}

function deepMerge(base, override) {
  if (!override || typeof override !== "object" || Array.isArray(override)) return override ?? base;
  const out = { ...(base || {}) };
  for (const [k, v] of Object.entries(override)) {
    if (v && typeof v === "object" && !Array.isArray(v) && base?.[k] && typeof base[k] === "object" && !Array.isArray(base[k])) {
      out[k] = deepMerge(base[k], v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

let _cfgCache = { mtime: 0, raw: null };
export function rawConfig() {
  const cfgPath = join(ROOT, "config.json");
  const mtime = existsSync(cfgPath) ? statSync(cfgPath).mtimeMs : 0;
  if (!_cfgCache.raw || mtime !== _cfgCache.mtime) {
    _cfgCache = { mtime, raw: readJSON(cfgPath, {}) };
  }
  return _cfgCache.raw;
}

export function listChannels() {
  const raw = rawConfig();
  const extra = Object.keys(raw.channels || {});
  return ["default", ...extra.filter((c) => c !== "default")];
}

export function cfg(channelId = _activeChannel) {
  const raw = rawConfig();
  if (_testChannels.has(channelId)) {
    return deepMerge(raw, _testChannels.get(channelId).configOverride);
  }
  if (!channelId || channelId === "default") return raw;
  const chOverride = raw.channels?.[channelId];
  if (!chOverride) {
    throw new Error(`Unknown channel "${channelId}". Configured channels: ${listChannels().join(", ")}`);
  }
  return deepMerge(raw, chOverride);
}

// Channel-scoped shared collections
const col = (name, fallback) => ({
  pathFor(channelId = _activeChannel) {
    return join(channelDataDir(channelId), name + ".json");
  },
  get path() {
    return this.pathFor(_activeChannel);
  },
  get(channelId = _activeChannel) {
    return readJSON(this.pathFor(channelId), fallback);
  },
  set(v, channelId = _activeChannel) {
    writeJSON(this.pathFor(channelId), v);
  },
});

export const hookBank = col("hook-bank", []);
export const contentMap = col("content-map", []);
export const lessons = col("lessons", []);
export const posted = col("posted", []);

export const today = () => new Date().toLocaleDateString("sv-SE");

export function runState(date = today(), channelId = _activeChannel) {
  const dir = join(channelDataDir(channelId), "runs");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, date + ".json");
  const s = readJSON(path, { date, channelId, done: [], log: [] });
  s.save = () => writeJSON(path, { ...s, save: undefined, mark: undefined, note: undefined });
  s.mark = (step) => {
    if (!s.done.includes(step)) s.done.push(step);
    s.save();
  };
  s.note = (msg) => {
    const clean = redactSecrets(msg);
    s.log.push(`${new Date().toLocaleTimeString()} ${clean}`);
    console.log("  " + clean);
    s.save();
  };
  return s;
}

const runKey = (f) => {
  const m = f.replace(".json", "").match(/^(\d{4}-\d{2}-\d{2})(?:-(\d+))?$/) || [];
  return [m[1] || f, +(m[2] || 1)];
};

export const allRuns = (channelId = _activeChannel) => {
  const dir = join(channelDataDir(channelId), "runs");
  mkdirSync(dir, { recursive: true });
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort((a, b) => {
      const [x, i] = runKey(a);
      const [y, j] = runKey(b);
      return x < y ? -1 : x > y ? 1 : i - j;
    });
};

const todays = (channelId = _activeChannel) =>
  allRuns(channelId)
    .map((f) => f.replace(".json", ""))
    .filter((r) => r.startsWith(today()));

export const currentRunId = (channelId = _activeChannel) => todays(channelId).at(-1) || today();
export const newRunId = (channelId = _activeChannel) => {
  const n = todays(channelId).length;
  return n ? `${today()}-${n + 1}` : today();
};
