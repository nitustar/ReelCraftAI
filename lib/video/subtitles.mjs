// UTF-8 SRT/VTT subtitle generator + Devanagari-compatible transparent PNG subtitle renderer.
// Uses headless Chrome/Playwright for native CoreText/HarfBuzz Devanagari & Latin shaping
// (required because Homebrew FFmpeg 9.1 here omits libass/drawtext), with Pillow fallback.

import { writeFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

function formatSrtTime(sec) {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const rem = ms % 1000;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(rem).padStart(3, "0")}`;
}

function formatVttTime(sec) {
  return formatSrtTime(sec).replace(",", ".");
}

export function buildSrt(lineTimings) {
  return (
    lineTimings
      .map((l, idx) => `${idx + 1}\n${formatSrtTime(l.start)} --> ${formatSrtTime(l.end)}\n${l.shown}\n`)
      .join("\n") + "\n"
  );
}

export function buildVtt(lineTimings) {
  return (
    "WEBVTT\n\n" +
    lineTimings
      .map((l, idx) => `${idx + 1}\n${formatVttTime(l.start)} --> ${formatVttTime(l.end)}\n${l.shown}\n`)
      .join("\n")
  );
}

export function writeSubtitleFiles(lineTimings, outDir, baseName = "subtitles") {
  mkdirSync(outDir, { recursive: true });
  const srtPath = join(outDir, `${baseName}.srt`);
  const vttPath = join(outDir, `${baseName}.vtt`);
  writeFileSync(srtPath, buildSrt(lineTimings), "utf8");
  writeFileSync(vttPath, buildVtt(lineTimings), "utf8");
  return { srtPath, vttPath };
}

function escapeHtml(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function subtitleHtml(text, { width, height, language = "en", neon = false }) {
  const isVertical = height > width;
  const bottomPx = isVertical ? Math.round(height * 0.14) : Math.round(height * 0.08);
  const maxWidth = isVertical ? Math.round(width * 0.86) : Math.round(width * 0.78);
  const fontSize = isVertical ? (text.length > 75 ? 42 : 48) : (text.length > 90 ? 36 : 42);
  const accent = neon ? "#38bdf8" : "#facc15";
  const fontStack =
    language === "hi"
      ? `'Kohinoor Devanagari', 'Devanagari Sangam MN', 'ITF Devanagari', 'Noto Sans Devanagari', sans-serif`
      : `'Inter', 'SF Pro Display', 'Helvetica Neue', 'Kohinoor Devanagari', sans-serif`;

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: ${width}px;
    height: ${height}px;
    background: transparent;
    overflow: hidden;
    font-family: ${fontStack};
  }
  .wrap {
    position: absolute;
    left: 0;
    right: 0;
    bottom: ${bottomPx}px;
    display: flex;
    justify-content: center;
    padding: 0 32px;
  }
  .pill {
    max-width: ${maxWidth}px;
    background: rgba(10, 12, 20, 0.86);
    border: 2px solid ${neon ? "rgba(56,189,248,0.85)" : "rgba(255,255,255,0.18)"};
    border-radius: 22px;
    padding: 18px 28px;
    text-align: center;
    color: #ffffff;
    font-size: ${fontSize}px;
    font-weight: 800;
    line-height: 1.32;
    letter-spacing: ${language === "hi" ? "0" : "-0.01em"};
    box-shadow: ${neon ? `0 0 28px rgba(56,189,248,0.35), 0 12px 30px rgba(0,0,0,0.6)` : `0 12px 32px rgba(0,0,0,0.65)`};
    text-shadow: 0 2px 6px rgba(0,0,0,0.9);
  }
  .bar {
    height: 4px;
    width: 64px;
    margin: 0 auto 10px auto;
    border-radius: 99px;
    background: ${accent};
  }
</style>
</head>
<body>
  <div class="wrap">
    <div class="pill">
      <div class="bar"></div>
      <div>${escapeHtml(text)}</div>
    </div>
  </div>
</body>
</html>`;
}

function renderSubtitlesPillowFallback(lineTimings, outDir, { width, height }) {
  const fontPath = "/System/Library/Fonts/Kohinoor.ttc";
  const payload = JSON.stringify({
    width,
    height,
    fontPath,
    items: lineTimings.map((l, idx) => ({
      text: l.shown,
      out: join(outDir, `sub-${String(idx).padStart(2, "0")}.png`),
    })),
  });
  const py = `
import json, textwrap
from PIL import Image, ImageDraw, ImageFont
cfg = json.loads(${JSON.stringify(payload)})
w, h = cfg["width"], cfg["height"]
try:
    font = ImageFont.truetype(cfg["fontPath"], 44 if h > w else 38)
except Exception:
    font = ImageFont.load_default()
for item in cfg["items"]:
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    lines = textwrap.wrap(item["text"], width=28 if h > w else 44) or [item["text"]]
    body = "\\n".join(lines[:4])
    bbox = draw.multiline_textbbox((0, 0), body, font=font, align="center", spacing=10)
    tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
    pad_x, pad_y = 28, 18
    bx = (w - tw) // 2 - pad_x
    by = h - int(h * (0.14 if h > w else 0.08)) - th - pad_y * 2
    draw.rounded_rectangle([bx, by, bx + tw + pad_x * 2, by + th + pad_y * 2], radius=20, fill=(10, 12, 20, 220), outline=(250, 204, 21, 200), width=2)
    draw.multiline_text((bx + pad_x, by + pad_y), body, font=font, fill=(255, 255, 255, 255), align="center", spacing=10)
    img.save(item["out"])
`;
  execFileSync("python3", ["-c", py], { stdio: "ignore" });
}

/**
 * Render transparent RGBA PNG subtitle overlays for every line (Devanagari-safe).
 */
export async function renderSubtitleOverlays(
  lineTimings,
  outDir,
  { width = 1080, height = 1920, language = "en", neon = false, page: sharedPage } = {}
) {
  mkdirSync(outDir, { recursive: true });
  const paths = lineTimings.map((_, i) => join(outDir, `sub-${String(i).padStart(2, "0")}.png`));

  let browser = null;
  let page = sharedPage || null;
  try {
    if (!page) {
      const { chromium } = await import("playwright");
      try {
        browser = await chromium.launch({ channel: "chrome", headless: true });
      } catch {
        browser = await chromium.launch({ headless: true });
      }
      const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
      page = await ctx.newPage();
    } else {
      await page.setViewportSize({ width, height });
    }

    for (let i = 0; i < lineTimings.length; i++) {
      const html = subtitleHtml(lineTimings[i].shown, { width, height, language, neon });
      await page.setContent(html, { waitUntil: "load" });
      await page.screenshot({ path: paths[i], omitBackground: true });
    }
    return paths;
  } catch {
    renderSubtitlesPillowFallback(lineTimings, outDir, { width, height });
    return paths;
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}
