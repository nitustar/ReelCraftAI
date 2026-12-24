// Cross-platform OS utilities (macOS, Linux, Windows) with safe non-shell argument execution.

import { execFile } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { delimiter, extname, join } from "node:path";

export function openBrowser(url) {
  const safeUrl = String(url || "").trim();
  if (!/^https?:\/\//i.test(safeUrl)) {
    throw new Error("Refusing to open non-HTTP(S) URL in browser.");
  }
  const platform = process.platform;
  if (platform === "darwin") {
    execFile("open", [safeUrl], () => {});
  } else if (platform === "win32") {
    execFile("cmd", ["/c", "start", "", safeUrl], () => {});
  } else {
    execFile("xdg-open", [safeUrl], () => {});
  }
}

function isFile(p) {
  try {
    return existsSync(p) && statSync(p).isFile();
  } catch {
    return false;
  }
}

function windowsExtraSearchDirs(binName) {
  const dirs = [];
  const localAppData = process.env.LOCALAPPDATA;
  if (!localAppData) return dirs;

  const linksDir = join(localAppData, "Microsoft", "WinGet", "Links");
  if (existsSync(linksDir)) dirs.push(linksDir);

  if (/^(ffmpeg|ffprobe|ffplay)$/i.test(binName)) {
    const pkgsDir = join(localAppData, "Microsoft", "WinGet", "Packages");
    if (existsSync(pkgsDir)) {
      try {
        for (const pkg of readdirSync(pkgsDir)) {
          if (!pkg.startsWith("Gyan.FFmpeg")) continue;
          const pkgPath = join(pkgsDir, pkg);
          for (const sub of readdirSync(pkgPath)) {
            const binDir = join(pkgPath, sub, "bin");
            if (existsSync(binDir)) dirs.push(binDir);
          }
        }
      } catch {
        // ignore unreadable package directories
      }
    }
  }
  return dirs;
}

/**
 * Locate an executable on PATH (and WinGet standard paths on Windows) without spawning `which`.
 */
export function findBinary(name) {
  const raw = String(name || "").trim();
  if (!raw) return null;
  if (isFile(raw)) return raw;

  const searchDirs = (process.env.PATH || "").split(delimiter).filter(Boolean);
  if (process.platform === "win32") {
    for (const extra of windowsExtraSearchDirs(raw)) {
      if (!searchDirs.includes(extra)) searchDirs.push(extra);
    }
  }

  const exts =
    process.platform === "win32"
      ? extname(raw)
        ? [""]
        : (process.env.PATHEXT || ".EXE;.CMD;.BAT;.COM")
            .split(";")
            .filter(Boolean)
      : [""];

  for (const dir of searchDirs) {
    for (const ext of exts) {
      const candidate = join(dir, raw + ext);
      if (isFile(candidate)) return candidate;
    }
  }
  return null;
}

export function resolveBinary(name) {
  return findBinary(name) || name;
}

/**
 * Format a filesystem path for FFmpeg's concat demuxer across Windows and POSIX.
 */
export function toFfmpegConcatPath(filePath) {
  return String(filePath || "").replace(/\\/g, "/").replace(/'/g, "'\\''");
}
