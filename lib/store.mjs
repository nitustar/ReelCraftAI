// Tiny JSON-file database: config, hook bank, content map, lessons, and one state file per day.
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const DATA = join(ROOT, "data");
mkdirSync(join(DATA, "runs"), { recursive: true });

export function readJSON(path, fallback) {
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : fallback;
}
export function writeJSON(path, v) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(v, null, 1));
}

let _cfg;
export function cfg() {
  if (!_cfg) _cfg = readJSON(join(ROOT, "config.json"));
  return _cfg;
}

// .env (KEY=VALUE lines) -> process.env
const envFile = join(ROOT, ".env");
if (existsSync(envFile))
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }

// Shared collections
const col = (name, fallback) => ({
  path: join(DATA, name + ".json"),
  get() { return readJSON(this.path, fallback); },
  set(v) { writeJSON(this.path, v); },
});
export const hookBank = col("hook-bank", []);       // [{hook, type, source, views, multiple, added}]
export const contentMap = col("content-map", []);   // [{topic, status: idea|proven|made|today|remix, proof, episode, added}]
export const lessons = col("lessons", []);          // [{lesson, from, date}]
export const posted = col("posted", []);            // [{episode, title, youtubeId, postedAt, checked, result}]

// One state file per daily run, so a crashed run resumes where it stopped.
export const today = () => new Date().toLocaleDateString("sv-SE"); // YYYY-MM-DD local
export function runState(date = today()) {
  const path = join(DATA, "runs", date + ".json");
  const s = readJSON(path, { date, done: [], log: [] });
  s.save = () => writeJSON(path, { ...s, save: undefined, mark: undefined, note: undefined });
  s.mark = (step) => { if (!s.done.includes(step)) s.done.push(step); s.save(); };
  s.note = (msg) => { s.log.push(`${new Date().toLocaleTimeString()} ${msg}`); console.log("  " + msg); s.save(); };
  return s;
}
// Sorted oldest -> newest; "2026-11-28" < "2026-11-28-2" < "2026-11-28-10".
const runKey = (f) => { const m = f.replace(".json", "").match(/^(\d{4}-\d{2}-\d{2})(?:-(\d+))?$/) || []; return [m[1] || f, +(m[2] || 1)]; };
export const allRuns = () => readdirSync(join(DATA, "runs")).filter((f) => f.endsWith(".json"))
  .sort((a, b) => { const [x, i] = runKey(a), [y, j] = runKey(b); return x < y ? -1 : x > y ? 1 : i - j; });
// Run ids: "2026-11-28", then "2026-11-28-2", "-3"... for extra runs the same day.
const todays = () => allRuns().map((f) => f.replace(".json", "")).filter((r) => r.startsWith(today()));
export const currentRunId = () => todays().at(-1) || today();
export const newRunId = () => { const n = todays().length; return n ? `${today()}-${n + 1}` : today(); };
