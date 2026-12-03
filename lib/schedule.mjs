// Cross-platform scheduler setup: macOS launchd plists, Linux crontab, Windows schtasks.

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { ROOT } from "./store.mjs";

function escapeXml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function buildLaunchdPlist({ label, programArgs, workingDir, logPath, calendarHour, calendarMinute, startIntervalSec }) {
  const scheduleBlock =
    calendarHour !== undefined
      ? `  <key>StartCalendarInterval</key>\n  <dict>\n    <key>Hour</key><integer>${calendarHour}</integer>\n    <key>Minute</key><integer>${calendarMinute || 0}</integer>\n  </dict>\n`
      : `  <key>StartInterval</key>\n  <integer>${startIntervalSec || 1800}</integer>\n`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${escapeXml(label)}</string>
  <key>ProgramArguments</key>
  <array>
${programArgs.map((a) => `    <string>${escapeXml(a)}</string>`).join("\n")}
  </array>
  <key>WorkingDirectory</key>
  <string>${escapeXml(workingDir)}</string>
  <key>StandardOutPath</key>
  <string>${escapeXml(logPath)}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(logPath)}</string>
${scheduleBlock}</dict>
</plist>
`;
}

export function installSchedule({
  channelId = "default",
  hour = 6,
  minute = 0,
  tickSeconds = 1800,
  launchAgentsDir = join(homedir(), "Library/LaunchAgents"),
  dryRun = false,
} = {}) {
  const nodeBin = process.execPath;
  const entry = resolve(ROOT, "agent.mjs");
  const logPath = resolve(ROOT, "data", "agent.log");
  const chArgs = channelId && channelId !== "default" ? ["--channel", channelId] : [];

  if (process.platform === "darwin") {
    mkdirSync(launchAgentsDir, { recursive: true });
    const safeCh = channelId.replace(/[^a-z0-9_-]/gi, "-");
    const dailyLabel = `com.reelcraftai.${safeCh}.daily`;
    const tickLabel = `com.reelcraftai.${safeCh}.tick`;
    const dailyPlist = join(launchAgentsDir, `${dailyLabel}.plist`);
    const tickPlist = join(launchAgentsDir, `${tickLabel}.plist`);

    writeFileSync(
      dailyPlist,
      buildLaunchdPlist({
        label: dailyLabel,
        programArgs: [nodeBin, entry, "run", ...chArgs],
        workingDir: ROOT,
        logPath,
        calendarHour: hour,
        calendarMinute: minute,
      }),
      "utf8"
    );
    writeFileSync(
      tickPlist,
      buildLaunchdPlist({
        label: tickLabel,
        programArgs: [nodeBin, entry, "tick", ...chArgs],
        workingDir: ROOT,
        logPath,
        startIntervalSec: tickSeconds,
      }),
      "utf8"
    );

    if (!dryRun) {
      for (const plist of [dailyPlist, tickPlist]) {
        try {
          execFileSync("launchctl", ["unload", plist], { stdio: "ignore" });
        } catch {
          // not loaded yet
        }
        execFileSync("launchctl", ["load", plist], { stdio: "inherit" });
      }
    }

    return { platform: "darwin", files: [dailyPlist, tickPlist], labels: [dailyLabel, tickLabel] };
  }

  if (process.platform === "win32") {
    const suffix = channelId === "default" ? "" : ` (${channelId})`;
    const chFlag = chArgs.join(" ");
    const mk = (name, sched, sub) => {
      const cmd = `cmd /c cd /d "${ROOT}" && "${nodeBin}" "${entry}" ${sub} ${chFlag} >> "${logPath}" 2>&1`;
      if (!dryRun) execFileSync("schtasks", ["/Create", "/F", "/TN", name, "/TR", cmd, ...sched], { stdio: "inherit" });
    };
    mk(`ReelCraftAI Daily${suffix}`, ["/SC", "DAILY", "/ST", `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`], "run");
    mk(`ReelCraftAI Tick${suffix}`, ["/SC", "MINUTE", "/MO", String(Math.max(1, Math.round(tickSeconds / 60)))], "tick");
    return { platform: "win32" };
  }

  // Linux crontab instructions
  const chFlag = chArgs.length ? " " + chArgs.join(" ") : "";
  return {
    platform: process.platform,
    crontab: [
      `${minute} ${hour} * * * cd "${ROOT}" && "${nodeBin}" "${entry}" run${chFlag} >> "${logPath}" 2>&1`,
      `*/${Math.max(1, Math.round(tickSeconds / 60))} * * * * cd "${ROOT}" && "${nodeBin}" "${entry}" tick${chFlag} >> "${logPath}" 2>&1`,
    ],
  };
}
