// Modular visual asset engine for ReelCraftAI ("box-world" scenes in 9:16 and 16:9).
// Uses local Qwen to plan scene diagrams, then renders crisp SVG/HTML backgrounds (Devanagari-safe)
// keeping all art strictly above the subtitle safe zone.

import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { ask } from "../llm.mjs";

const PALETTES = {
  cyan: { primary: "#38bdf8", secondary: "#0284c7", bg1: "#07101f", bg2: "#0d1b34", glow: "rgba(56,189,248,0.35)" },
  amber: { primary: "#fbbf24", secondary: "#d97706", bg1: "#141008", bg2: "#241b0a", glow: "rgba(251,191,36,0.35)" },
  emerald: { primary: "#34d399", secondary: "#059669", bg1: "#061510", bg2: "#0c281e", glow: "rgba(52,211,153,0.35)" },
  rose: { primary: "#fb7185", secondary: "#e11d48", bg1: "#190810", bg2: "#2b0d1b", glow: "rgba(251,113,133,0.35)" },
  violet: { primary: "#a78bfa", secondary: "#7c3aed", bg1: "#100a1f", bg2: "#1d1238", glow: "rgba(167,139,250,0.35)" },
};

const ICON_SVG = {
  chip: `<rect x="20" y="20" width="40" height="40" rx="6" fill="none" stroke="currentColor" stroke-width="3.5"/><rect x="30" y="30" width="20" height="20" rx="2" fill="currentColor" opacity="0.35"/><path d="M30 10v10M50 10v10M30 60v10M50 60v10M10 30h10M10 50h10M60 30h10M60 50h10" stroke="currentColor" stroke-width="3" stroke-linecap="round"/>`,
  lock: `<rect x="18" y="34" width="44" height="32" rx="7" fill="none" stroke="currentColor" stroke-width="3.5"/><path d="M26 34V24a14 14 0 0 1 28 0v10" fill="none" stroke="currentColor" stroke-width="3.5"/><circle cx="40" cy="50" r="4.5" fill="currentColor"/>`,
  signal: `<path d="M16 56c12-16 36-16 48 0M25 46c8-10 22-10 30 0M34 36c4-4 8-4 12 0" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round"/><circle cx="40" cy="60" r="4" fill="currentColor"/>`,
  bolt: `<path d="M44 10L20 44h18l-4 26 26-34H42z" fill="currentColor" opacity="0.9"/>`,
  eye: `<path d="M10 40s12-18 30-18 30 18 30 18-12 18-30 18-30-18-30-18z" fill="none" stroke="currentColor" stroke-width="3.5"/><circle cx="40" cy="40" r="9" fill="currentColor" opacity="0.8"/>`,
  gear: `<circle cx="40" cy="40" r="14" fill="none" stroke="currentColor" stroke-width="3.5"/><circle cx="40" cy="40" r="5" fill="currentColor"/><path d="M40 12v8M40 60v8M12 40h8M60 40h8M20 20l6 6M54 54l6 6M60 20l-6 6M26 54l-6 6" stroke="currentColor" stroke-width="3.5" stroke-linecap="round"/>`,
  plane: `<path d="M40 12l8 22 22 10v6l-22-5v14l7 5v5l-15-4-15 4v-5l7-5V45l-22 5v-6l22-10z" fill="currentColor" opacity="0.9"/>`,
  wave: `<path d="M10 40q10-20 20 0t20 0 20 0" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round"/><path d="M10 54q10-14 20 0t20 0 20 0" fill="none" stroke="currentColor" stroke-width="3" opacity="0.5" stroke-linecap="round"/>`,
};

function esc(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fallbackSceneSpecs(lines) {
  const keys = Object.keys(PALETTES);
  const icons = Object.keys(ICON_SVG);
  const types = ["flow", "diagram", "comparison", "gauge", "myth_bust", "callout"];
  return lines.map((l, i) => ({
    index: i,
    visualType: types[i % types.length],
    headline: l.shown.slice(0, 34),
    nodes: [l.shown.split(/\s+/).slice(0, 3).join(" "), i === 0 ? "HOOK" : `STEP ${i}`],
    accent: keys[i % keys.length],
    icon: icons[i % icons.length],
  }));
}

export async function planSceneSpecs(title, lineTimings, { language = "en", useLLM = true } = {}) {
  if (!useLLM) return fallbackSceneSpecs(lineTimings);

  try {
    const res = await ask(
      `Design minimal "box-world" visual diagram metadata for each line of this ${language === "hi" ? "Hindi" : "English"} short explainer video titled "${title}".\n` +
        `Keep "headline" <= 4 words and "nodes" to 2-3 very short labels (1-3 words each) in the same language as the line.\n\n` +
        `Lines:\n` +
        lineTimings.map((l, i) => `${i}: ${l.shown}`).join("\n"),
      {
        system: "You are a motion-graphics art director. Return concise JSON scene specs only.",
        schema: {
          type: "object",
          required: ["scenes"],
          properties: {
            scenes: {
              type: "array",
              items: {
                type: "object",
                required: ["index", "visualType", "headline", "nodes", "accent", "icon"],
                properties: {
                  index: { type: "integer" },
                  visualType: { type: "string", enum: ["diagram", "comparison", "gauge", "flow", "callout", "myth_bust"] },
                  headline: { type: "string" },
                  nodes: { type: "array", items: { type: "string" } },
                  accent: { type: "string", enum: ["cyan", "amber", "emerald", "rose", "violet"] },
                  icon: { type: "string", enum: ["chip", "lock", "signal", "bolt", "eye", "gear", "plane", "wave"] },
                },
              },
            },
          },
        },
      }
    );
    const byIdx = new Map((res.scenes || []).map((x) => [x.index, x]));
    const fb = fallbackSceneSpecs(lineTimings);
    return lineTimings.map((l, i) => ({
      ...fb[i],
      ...(byIdx.get(i) || {}),
      nodes: (byIdx.get(i)?.nodes || fb[i].nodes).slice(0, 3),
    }));
  } catch {
    return fallbackSceneSpecs(lineTimings);
  }
}

export function getSafeZone(width, height) {
  const isVertical = height > width;
  return {
    width,
    height,
    artTop: isVertical ? 140 : 100,
    artBottom: isVertical ? 1360 : 790, // Keeps art strictly above subtitle safe zone (y~1380 on 9:16)
    subtitleTop: isVertical ? 1380 : 810,
  };
}

function renderDiagramBody(spec, pal, { isVertical }) {
  const nodes = (spec.nodes && spec.nodes.length ? spec.nodes : ["INPUT", "PROCESS", "OUTPUT"]).slice(0, 3);
  const icon = ICON_SVG[spec.icon] || ICON_SVG.chip;

  if (spec.visualType === "comparison" || spec.visualType === "myth_bust") {
    const left = nodes[0] || "MYTH";
    const right = nodes[1] || "REALITY";
    return `
      <div class="compare">
        <div class="card bad">
          <div class="lbl">${spec.visualType === "myth_bust" ? "MYTH" : "BEFORE"}</div>
          <div class="val">${esc(left)}</div>
        </div>
        <div class="arrow">→</div>
        <div class="card good">
          <div class="lbl">${spec.visualType === "myth_bust" ? "FACT" : "REALITY"}</div>
          <div class="val">${esc(right)}</div>
        </div>
      </div>
      <div class="icon-badge"><svg viewBox="0 0 80 80">${icon}</svg></div>
    `;
  }

  if (spec.visualType === "gauge") {
    const val = nodes[0] || "100%";
    const sub = nodes[1] || "ACTIVE";
    return `
      <div class="gauge-wrap">
        <svg viewBox="0 0 260 160" class="gauge">
          <path d="M30 140 A100 100 0 0 1 230 140" fill="none" stroke="rgba(255,255,255,0.12)" stroke-width="20" stroke-linecap="round"/>
          <path d="M30 140 A100 100 0 0 1 200 68" fill="none" stroke="${pal.primary}" stroke-width="20" stroke-linecap="round"/>
        </svg>
        <div class="gauge-val">${esc(val)}</div>
        <div class="gauge-sub">${esc(sub)}</div>
      </div>
    `;
  }

  // Default: box-world flow / diagram / callout
  const cards = nodes
    .map(
      (n, idx) => `
      <div class="flow-card ${idx === nodes.length - 1 ? "active" : ""}">
        <div class="step-num">0${idx + 1}</div>
        <div class="step-txt">${esc(n)}</div>
      </div>`
    )
    .join(`<div class="flow-arrow">${isVertical ? "↓" : "→"}</div>`);

  return `
    <div class="icon-hero"><svg viewBox="0 0 80 80">${icon}</svg></div>
    <div class="flow ${isVertical ? "col" : "row"}">${cards}</div>
  `;
}

function sceneHtml({ title, spec, index, total, width, height, language = "en", styleFlags = {} }) {
  const isVertical = height > width;
  const pal = PALETTES[spec.accent] || PALETTES.cyan;
  const neon = Boolean(styleFlags.neon);
  const progress = Boolean(styleFlags.progress);
  const chapters = Boolean(styleFlags.chapters);
  const safe = getSafeZone(width, height);
  const pct = Math.round(((index + 1) / Math.max(1, total)) * 100);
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
    overflow: hidden;
    font-family: ${fontStack};
    color: #f8fafc;
    background: radial-gradient(circle at 50% 25%, ${pal.bg2}, ${pal.bg1} 72%);
  }
  .grid {
    position: absolute;
    inset: 0;
    background-image:
      linear-gradient(to right, rgba(255,255,255,${neon ? "0.06" : "0.03"}) 1px, transparent 1px),
      linear-gradient(to bottom, rgba(255,255,255,${neon ? "0.06" : "0.03"}) 1px, transparent 1px);
    background-size: 56px 56px;
  }
  .topbar {
    position: absolute;
    top: 34px;
    left: 48px;
    right: 48px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
  }
  .badge {
    padding: 8px 18px;
    border-radius: 99px;
    font-size: ${isVertical ? 24 : 20}px;
    font-weight: 700;
    letter-spacing: 0.04em;
    background: rgba(15, 23, 42, 0.78);
    border: 1.5px solid ${neon ? pal.primary : "rgba(255,255,255,0.16)"};
    color: ${pal.primary};
    box-shadow: ${neon ? `0 0 20px ${pal.glow}` : "none"};
  }
  .prog-track {
    position: absolute;
    top: 0; left: 0; right: 0; height: 8px;
    background: rgba(255,255,255,0.12);
  }
  .prog-fill {
    height: 100%;
    width: ${pct}%;
    background: ${pal.primary};
    box-shadow: 0 0 18px ${pal.primary};
  }
  .stage {
    position: absolute;
    left: 56px;
    right: 56px;
    top: ${safe.artTop}px;
    height: ${safe.artBottom - safe.artTop}px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: ${isVertical ? 38 : 26}px;
    padding: 36px;
    border-radius: 34px;
    background: rgba(9, 13, 24, 0.52);
    border: 2px solid ${neon ? pal.primary : "rgba(255,255,255,0.1)"};
    box-shadow: ${neon ? `0 0 48px ${pal.glow}, inset 0 0 36px rgba(255,255,255,0.03)` : "0 24px 60px rgba(0,0,0,0.45)"};
  }
  .headline {
    font-size: ${isVertical ? 54 : 48}px;
    font-weight: 900;
    text-align: center;
    line-height: 1.18;
    color: #ffffff;
    max-width: 92%;
    text-shadow: 0 4px 16px rgba(0,0,0,0.55);
  }
  .icon-hero {
    width: ${isVertical ? 148 : 116}px;
    height: ${isVertical ? 148 : 116}px;
    color: ${pal.primary};
    display: grid;
    place-items: center;
    border-radius: 30px;
    background: rgba(255,255,255,0.04);
    border: 2px solid ${pal.primary};
    box-shadow: 0 0 36px ${pal.glow};
    padding: 18px;
  }
  .icon-hero svg, .icon-badge svg { width: 100%; height: 100%; }
  .icon-badge {
    width: 86px; height: 86px; color: ${pal.primary};
    opacity: 0.9;
  }
  .flow {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: ${isVertical ? 18 : 22}px;
    width: 100%;
  }
  .flow.col { flex-direction: column; }
  .flow.row { flex-direction: row; }
  .flow-card {
    display: flex;
    align-items: center;
    gap: 18px;
    width: ${isVertical ? "86%" : "29%"};
    padding: ${isVertical ? "24px 28px" : "24px 22px"};
    border-radius: 22px;
    background: rgba(15, 23, 42, 0.88);
    border: 2px solid rgba(255,255,255,0.16);
  }
  .flow-card.active {
    border-color: ${pal.primary};
    box-shadow: 0 0 28px ${pal.glow};
  }
  .step-num {
    flex: none;
    width: 46px; height: 46px;
    border-radius: 14px;
    display: grid; place-items: center;
    background: ${pal.primary};
    color: #04101d;
    font-weight: 900;
    font-size: 22px;
  }
  .step-txt {
    font-size: ${isVertical ? 34 : 26}px;
    font-weight: 700;
    line-height: 1.25;
  }
  .flow-arrow {
    font-size: 36px;
    font-weight: 900;
    color: ${pal.primary};
  }
  .compare {
    display: flex;
    flex-direction: ${isVertical ? "column" : "row"};
    align-items: center;
    justify-content: center;
    gap: 24px;
    width: 100%;
  }
  .card {
    width: ${isVertical ? "84%" : "40%"};
    padding: 32px;
    border-radius: 26px;
    background: rgba(15, 23, 42, 0.9);
    border: 2px solid rgba(255,255,255,0.16);
    text-align: center;
  }
  .card.bad { border-color: #fb7185; }
  .card.good { border-color: ${pal.primary}; box-shadow: 0 0 30px ${pal.glow}; }
  .card .lbl { font-size: 20px; font-weight: 800; letter-spacing: 0.08em; opacity: 0.78; margin-bottom: 10px; }
  .card .val { font-size: 34px; font-weight: 800; line-height: 1.25; }
  .arrow { font-size: 46px; font-weight: 900; color: ${pal.primary}; }
  .gauge-wrap { display: flex; flex-direction: column; align-items: center; gap: 10px; }
  .gauge { width: ${isVertical ? 480 : 420}px; }
  .gauge-val { font-size: 62px; font-weight: 900; color: ${pal.primary}; margin-top: -26px; }
  .gauge-sub { font-size: 30px; font-weight: 700; color: #cbd5e1; }
</style>
</head>
<body>
  <div class="grid"></div>
  ${progress || chapters ? `<div class="prog-track"><div class="prog-fill"></div></div>` : ""}
  <div class="topbar">
    <div class="badge">${esc(title.slice(0, 32))}</div>
    ${chapters ? `<div class="badge">${index + 1} / ${total}</div>` : ""}
  </div>
  <div class="stage">
    <div class="headline">${esc(spec.headline)}</div>
    ${renderDiagramBody(spec, pal, { isVertical })}
  </div>
</body>
</html>`;
}

function renderScenesPillowFallback(specs, outDir, { title, width, height }) {
  const payload = JSON.stringify({
    width,
    height,
    title,
    fontPath: "/System/Library/Fonts/Kohinoor.ttc",
    items: specs.map((spec, i) => ({
      headline: spec.headline,
      nodes: spec.nodes || [],
      out: join(outDir, `scene-${String(i).padStart(2, "0")}.png`),
    })),
  });
  const py = `
import json
from PIL import Image, ImageDraw, ImageFont
cfg = json.loads(${JSON.stringify(payload)})
w, h = cfg["width"], cfg["height"]
try:
    f_big = ImageFont.truetype(cfg["fontPath"], 52 if h > w else 44)
    f_sm = ImageFont.truetype(cfg["fontPath"], 34 if h > w else 28)
except Exception:
    f_big = f_sm = ImageFont.load_default()
for idx, item in enumerate(cfg["items"]):
    img = Image.new("RGB", (w, h), (10, 18, 34))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([48, 130, w - 48, int(h * 0.7)], radius=28, fill=(17, 27, 48), outline=(56, 189, 248), width=3)
    d.text((88, 190), item["headline"][:40], font=f_big, fill=(248, 250, 252))
    y = 320
    for n in item["nodes"][:3]:
        d.rounded_rectangle([96, y, w - 96, y + 110], radius=18, fill=(24, 38, 66), outline=(148, 163, 184), width=2)
        d.text((130, y + 32), str(n)[:42], font=f_sm, fill=(226, 232, 240))
        y += 140
    img.save(item["out"])
`;
  execFileSync("python3", ["-c", py], { stdio: "ignore" });
}

export async function renderSceneAssets(
  specs,
  outDir,
  { title = "ReelCraftAI", width = 1080, height = 1920, language = "en", styleFlags = {}, page: sharedPage } = {}
) {
  mkdirSync(outDir, { recursive: true });
  const paths = specs.map((_, i) => join(outDir, `scene-${String(i).padStart(2, "0")}.png`));
  writeFileSync(join(outDir, "scene-specs.json"), JSON.stringify(specs, null, 2), "utf8");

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

    for (let i = 0; i < specs.length; i++) {
      const html = sceneHtml({
        title,
        spec: specs[i],
        index: i,
        total: specs.length,
        width,
        height,
        language,
        styleFlags,
      });
      await page.setContent(html, { waitUntil: "load" });
      await page.screenshot({ path: paths[i] });
    }
    return paths;
  } catch {
    renderScenesPillowFallback(specs, outDir, { title, width, height });
    return paths;
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}
