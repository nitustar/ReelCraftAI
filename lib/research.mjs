// Independent YouTube research module using Playwright (no Claude CLI / MCP dependency).
// Scrapes real Shorts metrics deterministically in Chrome, then uses local Qwen only for topic relevance classification.

import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { ask } from "./llm.mjs";
import { cfg, channelDataDir, getActiveChannel, contentMap, readJSON, writeJSON } from "./store.mjs";
import * as yt from "./youtube.mjs";

export const median = (arr) => {
  const s = [...arr].filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
};

/**
 * Deterministic view-count parser supporting YouTube suffixes (K, M, B) and Indian units (L, Cr).
 */
export function parseViews(raw) {
  if (typeof raw === "number" && Number.isFinite(raw)) return Math.round(raw);
  const s = String(raw || "").trim().toLowerCase().replace(/,/g, "");
  if (!s || /no views/.test(s)) return 0;
  const m = s.match(/(\d+(?:\.\d+)?)\s*([kmb]|lakh|lac|cr|crore)?\b/);
  if (!m) return null;
  const num = parseFloat(m[1]);
  const unit = m[2] || "";
  const mult =
    unit === "k" ? 1e3 :
    unit === "m" ? 1e6 :
    unit === "b" ? 1e9 :
    unit === "lakh" || unit === "lac" ? 1e5 :
    unit === "cr" || unit === "crore" ? 1e7 : 1;
  return Math.round(num * mult);
}

export function extractVideoId(url) {
  const m = String(url || "").match(/shorts\/([\w-]{6,})|v=([\w-]{6,})/);
  return m ? (m[1] || m[2]) : undefined;
}

export function normalizeHandle(input) {
  const m = String(input || "").match(/@[\w.-]+/);
  return m ? m[0].toLowerCase() : String(input || "").trim().toLowerCase();
}

export function computeChannelOutliers(videos, { channel, multiple = 3, lastN = 30 }) {
  const slice = videos.slice(0, lastN).filter((v) => Number.isFinite(v.views) && v.views >= 0);
  const norm = median(slice.map((v) => v.views)) || 1;
  const outliers = [];
  if (norm >= 50) {
    for (const v of slice) {
      const mult = +(v.views / norm).toFixed(1);
      if (mult >= multiple) {
        outliers.push({
          ...v,
          channel,
          channelNormal: norm,
          multiple: mult,
          id: v.id || extractVideoId(v.url),
        });
      }
    }
  }
  return { shortsSeen: slice.length, median: norm, outliers };
}

async function dismissConsent(page) {
  try {
    const btn = page.locator('button:has-text("Reject all"), button[aria-label*="Reject all"]').first();
    if (await btn.isVisible({ timeout: 2500 })) {
      await btn.click({ timeout: 2000 });
      await page.waitForTimeout(800);
    }
  } catch {
    // Consent banner not shown
  }
}

async function scrapeShortsTiles(page, limit = 30) {
  for (let i = 0; i < 2; i++) {
    await page.evaluate(() => window.scrollBy(0, 1400));
    await page.waitForTimeout(700);
  }

  const raw = await page.evaluate((maxItems) => {
    const items = [];
    const seen = new Set();
    const links = document.querySelectorAll('a[href*="/shorts/"]');
    for (const a of links) {
      const href = a.getAttribute("href") || "";
      const m = href.match(/\/shorts\/([\w-]{6,})/);
      if (!m) continue;
      const url = "https://www.youtube.com/shorts/" + m[1];
      if (seen.has(url)) continue;

      const card = a.closest("ytd-rich-item-renderer, ytm-shorts-lockup-view-model, ytd-reel-item-renderer, ytd-video-renderer") || a.parentElement?.parentElement;
      const fullText = (card?.innerText || a.innerText || "").replace(/\s+/g, " ").trim();
      const aria = a.getAttribute("aria-label") || "";
      const titleEl = card?.querySelector("#video-title, h3, .shortsLockupViewModelHostMetadataTitle span, [id*='title']");
      const title = (titleEl?.textContent || aria || fullText.split("views")[0] || "").replace(/\s+/g, " ").trim();

      const viewMatch = (aria + " " + fullText).match(/(\d+(?:[.,]\d+)?\s*[KMB]?\s*views?|No views)/i);
      const viewsText = viewMatch ? viewMatch[1] : "";

      if (title) {
        seen.add(url);
        items.push({ title: title.slice(0, 160), url, viewsText });
      }
      if (items.length >= maxItems) break;
    }
    return items;
  }, limit);

  return raw
    .map((r) => ({ title: r.title, url: r.url, id: extractVideoId(r.url), views: parseViews(r.viewsText) }))
    .filter((r) => r.views !== null);
}

async function scrapeSearchShorts(page, query) {
  const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query + " shorts")}`;
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 25_000 });
  await dismissConsent(page);
  await page.waitForTimeout(1400);

  const data = await page.evaluate(() => {
    const videos = [];
    const channels = [];
    const seenV = new Set();
    const seenC = new Set();

    const cards = document.querySelectorAll("ytd-video-renderer, ytd-reel-item-renderer, ytm-shorts-lockup-view-model");
    for (const card of cards) {
      const a = card.querySelector('a[href*="/shorts/"], a[href*="/watch?v="]');
      if (!a) continue;
      const href = a.getAttribute("href") || "";
      const absUrl = href.startsWith("http") ? href : "https://www.youtube.com" + href;
      if (seenV.has(absUrl)) continue;
      seenV.add(absUrl);

      const title = (card.querySelector("#video-title, h3")?.textContent || a.getAttribute("title") || "").replace(/\s+/g, " ").trim();
      const text = (card.innerText || "").replace(/\s+/g, " ").trim();
      const viewMatch = text.match(/(\d+(?:[.,]\d+)?\s*[KMB]?\s*views?)/i);
      const chLink = card.querySelector('a[href^="/@"]');
      const handle = chLink?.getAttribute("href")?.match(/\/(@[\w.-]+)/)?.[1] || "";

      if (handle && !seenC.has(handle.toLowerCase())) {
        seenC.add(handle.toLowerCase());
        channels.push(handle);
      }
      if (title && viewMatch) {
        videos.push({ title: title.slice(0, 160), url: absUrl, viewsText: viewMatch[1], channel: handle || "YouTube" });
      }
      if (videos.length >= 20) break;
    }
    return { videos, channels };
  });

  return {
    videos: data.videos.map((v) => ({ ...v, id: extractVideoId(v.url), views: parseViews(v.viewsText) })).filter((v) => v.views !== null),
    channels: data.channels,
  };
}

export async function classifyCandidates(candidates, { niche, madeTopics = [] } = {}) {
  if (!candidates.length) return [];
  const batch = candidates.slice(0, 25);
  const res = await ask(
    `Classify which YouTube Shorts fit our niche: "${niche}".\n` +
      `Already made topics (mark onTopic=false if duplicate): ${madeTopics.join("; ") || "(none)"}\n\n` +
      `Candidates:\n` +
      batch.map((c, i) => `${i}: "${c.title}" (${c.channel}, ${c.views} views, ${c.multiple}x)`).join("\n"),
    {
      system: "You are a strict niche relevance filter. Return JSON only.",
      schema: {
        type: "object",
        required: ["items"],
        properties: {
          items: {
            type: "array",
            items: {
              type: "object",
              required: ["index", "onTopic", "note"],
              properties: {
                index: { type: "integer" },
                onTopic: { type: "boolean" },
                note: { type: "string" },
              },
            },
          },
        },
      },
    }
  );

  const byIndex = new Map((res.items || []).map((x) => [x.index, x]));
  return batch.map((c, i) => {
    const tag = byIndex.get(i);
    return {
      ...c,
      onTopic: tag ? Boolean(tag.onTopic) : true,
      note: tag?.note || "",
    };
  });
}

export async function runBrowserResearch(s, { channelCfg, channelId = getActiveChannel() } = {}) {
  const conf = channelCfg || cfg(channelId);
  const c = conf.research;
  const chDir = channelDataDir(channelId);
  const shotsDir = join(chDir, "research-shots", s.date);
  mkdirSync(shotsDir, { recursive: true });

  const discoveredPath = join(chDir, "discovered-channels.json");
  const channelStatsPath = join(chDir, "channel-stats.json");
  const known = (c.channels || []).filter((x) => x && !x.includes("REPLACE"));
  const discovered = readJSON(discoveredPath, []);
  const checkedSet = new Set();
  const queue = [...new Set([...known, ...discovered.filter((d) => d.keep !== false).map((d) => d.handle)])];

  const { chromium } = await import("playwright");
  let browser;
  try {
    browser = await chromium.launch({
      channel: "chrome",
      headless: !c.showBrowser,
      args: ["--disable-blink-features=AutomationControlled"],
    });
  } catch {
    browser = await chromium.launch({ headless: !c.showBrowser });
  }

  let pagesVisited = 0;
  const maxPages = c.maxPages || 14;
  const ownShorts = [];
  const channelsChecked = [];
  const rawOutliers = [];
  const newlyDiscovered = [];
  const shots = [];

  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 1000 },
      locale: "en-US",
    });
    const page = await context.newPage();

    // Step 0: Own channel Shorts
    if (conf.myChannel && !conf.myChannel.includes("REPLACE")) {
      const handle = conf.myChannel.startsWith("@") ? conf.myChannel : "@" + conf.myChannel;
      try {
        await page.goto(`https://www.youtube.com/${handle}/shorts`, { waitUntil: "domcontentloaded", timeout: 25_000 });
        await dismissConsent(page);
        await page.waitForTimeout(1500);
        pagesVisited += 1;
        const own = await scrapeShortsTiles(page, c.lastN || 30);
        ownShorts.push(...own);
        const shotPath = join(shotsDir, "00-our-channel.png");
        await page.screenshot({ path: shotPath });
        shots.push(shotPath);
      } catch (e) {
        s.note(`research: own channel check failed: ${e.message}`);
      }
    }

    // Step 1: Known & previously discovered channels
    for (const h of queue) {
      if (pagesVisited >= maxPages) break;
      const normH = normalizeHandle(h);
      if (!normH || checkedSet.has(normH)) continue;
      checkedSet.add(normH);
      try {
        const slug = h.startsWith("@") ? h : "@" + h;
        await page.goto(`https://www.youtube.com/${slug}/shorts`, { waitUntil: "domcontentloaded", timeout: 25_000 });
        await dismissConsent(page);
        await page.waitForTimeout(1400);
        pagesVisited += 1;
        const tiles = await scrapeShortsTiles(page, c.lastN || 30);
        const res = computeChannelOutliers(tiles, { channel: slug, multiple: c.outlierMultiple || 3, lastN: c.lastN || 30 });
        channelsChecked.push({ handle: slug, shortsSeen: res.shortsSeen, median: res.median });
        rawOutliers.push(...res.outliers);
        const safeName = slug.replace(/[^a-z0-9_-]/gi, "_");
        const shotPath = join(shotsDir, `${String(pagesVisited).padStart(2, "0")}-${safeName}.png`);
        await page.screenshot({ path: shotPath });
        shots.push(shotPath);
      } catch (e) {
        s.note(`research: channel ${h} failed: ${e.message}`);
      }
    }

    // Step 2: Search queries to discover new channels
    const candidateHandles = [];
    for (const q of c.searches || []) {
      if (pagesVisited >= maxPages) break;
      try {
        const found = await scrapeSearchShorts(page, q);
        pagesVisited += 1;
        for (const ch of found.channels) {
          const normH = normalizeHandle(ch);
          if (!checkedSet.has(normH) && !candidateHandles.some((x) => normalizeHandle(x) === normH)) {
            candidateHandles.push(ch);
          }
        }
        const shotPath = join(shotsDir, `${String(pagesVisited).padStart(2, "0")}-search.png`);
        await page.screenshot({ path: shotPath });
        shots.push(shotPath);
      } catch (e) {
        s.note(`research: search "${q}" failed: ${e.message}`);
      }
    }

    // Step 3: Inspect up to maxDiscover newly discovered channels
    let inspectedNew = 0;
    const maxDiscover = c.maxDiscover ?? 4;
    for (const h of candidateHandles) {
      if (inspectedNew >= maxDiscover || pagesVisited >= maxPages) break;
      const normH = normalizeHandle(h);
      if (checkedSet.has(normH)) continue;
      checkedSet.add(normH);
      inspectedNew += 1;
      try {
        await page.goto(`https://www.youtube.com/${h}/shorts`, { waitUntil: "domcontentloaded", timeout: 25_000 });
        await page.waitForTimeout(1400);
        pagesVisited += 1;
        const tiles = await scrapeShortsTiles(page, c.lastN || 30);
        const res = computeChannelOutliers(tiles, { channel: h, multiple: c.outlierMultiple || 3, lastN: c.lastN || 30 });
        channelsChecked.push({ handle: h, shortsSeen: res.shortsSeen, median: res.median });
        if (res.outliers.length > 0) {
          rawOutliers.push(...res.outliers);
          newlyDiscovered.push({ handle: h, why: `Found ${res.outliers.length} outlier(s) vs median ${res.median} views`, found: s.date });
        }
        const safeName = h.replace(/[^a-z0-9_-]/gi, "_");
        const shotPath = join(shotsDir, `${String(pagesVisited).padStart(2, "0")}-${safeName}.png`);
        await page.screenshot({ path: shotPath });
        shots.push(shotPath);
      } catch (e) {
        s.note(`research: discovered ${h} failed: ${e.message}`);
      }
    }
  } finally {
    await browser.close().catch(() => {});
  }

  // Classify scraped outliers with local Qwen
  const madeTopics = contentMap.get(channelId).filter((m) => m.status === "made").map((m) => m.topic);
  let classified = rawOutliers;
  if (rawOutliers.length > 0) {
    try {
      classified = await classifyCandidates(rawOutliers, { niche: conf.niche, madeTopics });
    } catch (e) {
      s.note(`research: Qwen topic filter skipped (${e.message}), keeping deterministic outliers`);
    }
  }

  const dropped = classified.filter((o) => o.onTopic === false).length;
  if (dropped) s.note(`research: dropped ${dropped} off-topic outliers`);

  const outliers = classified
    .filter((o) => o.onTopic !== false)
    .sort((a, b) => b.multiple - a.multiple)
    .slice(0, 15);

  for (const d of newlyDiscovered) {
    if (!discovered.some((x) => x.handle.toLowerCase() === d.handle.toLowerCase())) {
      discovered.push(d);
    }
  }
  writeJSON(discoveredPath, discovered);

  if (ownShorts.length) {
    const med = median(ownShorts.map((v) => v.views)) || 1;
    writeJSON(channelStatsPath, {
      date: s.date,
      median: med,
      shorts: ownShorts.map((v) => ({ ...v, multiple: +(v.views / med).toFixed(2) })),
    });
    const best = [...ownShorts].sort((a, b) => b.views - a.views)[0];
    s.note(`research: our channel: ${ownShorts.length} Shorts, normal ${med.toLocaleString()} views, best "${best.title}"`);
  }

  for (const ch of channelsChecked) {
    s.note(`research: ${ch.handle}: ${ch.shortsSeen} Shorts, normal ${ch.median.toLocaleString()} views`);
  }

  const allShots = readdirSync(shotsDir).filter((f) => /\.(png|jpe?g)$/i.test(f)).map((f) => join(shotsDir, f));
  s.outliers = outliers;
  s.channelsChecked = channelsChecked;
  s.shots = allShots;
  s.note(
    `research: ${outliers.length} outliers, ${allShots.length} screenshots, ${newlyDiscovered.length} channels discovered.` +
      (outliers.length ? " Top: " + outliers.slice(0, 3).map((o) => `"${o.title}" ${o.multiple}x`).join(", ") : "")
  );
  return { ownShorts, outliers, channelsChecked, discovered: newlyDiscovered, shots: allShots };
}

export async function runApiResearch(s, { channelCfg } = {}) {
  const conf = channelCfg || cfg();
  const c = conf.research;
  if (!yt.hasKey()) {
    s.note("research: no YT_API_KEY, skipped (strategy will use the content map only)");
    s.outliers = [];
    return;
  }
  const found = [];
  for (const h of (c.channels || []).filter((x) => !x.includes("REPLACE"))) {
    try {
      const ch = await yt.channelByHandle(h);
      let vids = await yt.lastUploads(ch.uploads, c.lastN);
      if (c.shortsOnly) vids = vids.filter((v) => v.seconds <= c.maxSeconds);
      const norm = median(vids.map((v) => v.views)) || 1;
      for (const v of vids) {
        if (v.views >= norm * c.outlierMultiple) {
          found.push({ ...v, channel: ch.title, channelNormal: norm, multiple: +(v.views / norm).toFixed(1) });
        }
      }
      s.note(`research: ${ch.title}: ${vids.length} videos, normal ${norm.toLocaleString()} views`);
    } catch (e) {
      s.note(`research: ${h} failed: ${e.message}`);
    }
  }
  s.outliers = found.sort((a, b) => b.multiple - a.multiple).slice(0, 12);
  s.note(`research: ${s.outliers.length} outliers: ` + (s.outliers.slice(0, 4).map((o) => `"${o.title}" ${o.multiple}x`).join(", ") || "none"));
}
