// Cross-platform OS utilities (macOS, Linux, Windows) with safe non-shell argument execution.

import { execFile } from "node:child_process";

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
