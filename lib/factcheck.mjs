// Independent web-grounded fact-checker (replaces Claude's built-in WebSearch/WebFetch).
// Uses public Wikipedia + DuckDuckGo HTML search and page extraction, then verifies claims via local Qwen.
// Never fabricates sources or marks claims verified without retrieved evidence.

import { ask } from "./llm.mjs";

const USER_AGENT = "ReelCraftAI-FactCheck/1.0 (+https://github.com/local-first)";

function decodeHtmlEntities(s) {
  return String(s || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ");
}

export function stripHtml(html) {
  return decodeHtmlEntities(
    String(html || "")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
  );
}

async function fetchWithTimeout(url, timeoutMs = 10_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "text/html,application/json;q=0.9,*/*;q=0.8" },
      signal: controller.signal,
      redirect: "follow",
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function searchWikipedia(query, { maxResults = 3, timeoutMs = 10_000 } = {}) {
  const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=${maxResults}&format=json`;
  const res = await fetchWithTimeout(url, timeoutMs);
  if (!res.ok) throw new Error(`Wikipedia search HTTP ${res.status}`);
  const j = await res.json();
  const items = j?.query?.search || [];

  const results = [];
  for (const item of items.slice(0, maxResults)) {
    const title = item.title;
    const pageUrl = `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`;
    let excerpt = stripHtml(item.snippet || "");
    try {
      const sumRes = await fetchWithTimeout(
        `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, "_"))}`,
        timeoutMs
      );
      if (sumRes.ok) {
        const sum = await sumRes.json();
        if (sum.extract) excerpt = sum.extract.slice(0, 1400);
      }
    } catch {
      // keep search snippet
    }
    results.push({
      url: pageUrl,
      title: `${title} - Wikipedia`,
      excerpt,
      query,
      fetchedAt: new Date().toISOString(),
    });
  }
  return results;
}

export async function searchDuckDuckGo(query, { maxResults = 4, timeoutMs = 12_000 } = {}) {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  const res = await fetchWithTimeout(url, timeoutMs);
  if (!res.ok) throw new Error(`DuckDuckGo HTTP ${res.status}`);
  const html = await res.text();

  const results = [];
  const linkRe = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  const snippetRe = /<a[^>]+class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/gi;
  const snippets = [];
  let sm;
  while ((sm = snippetRe.exec(html)) !== null) snippets.push(stripHtml(sm[1]));

  let lm;
  let idx = 0;
  while ((lm = linkRe.exec(html)) !== null && results.length < maxResults) {
    let href = decodeHtmlEntities(lm[1]);
    if (href.startsWith("//")) href = "https:" + href;
    try {
      const u = new URL(href, "https://duckduckgo.com");
      const uddg = u.searchParams.get("uddg");
      if (uddg) href = uddg;
    } catch {
      continue;
    }
    if (!/^https?:\/\//i.test(href) || /duckduckgo\.com\/y\.js/i.test(href)) continue;

    results.push({
      url: href,
      title: stripHtml(lm[2]),
      excerpt: snippets[idx] || "",
      query,
      fetchedAt: new Date().toISOString(),
    });
    idx += 1;
  }
  return results;
}

export async function fetchEvidenceUrl(url, { timeoutMs = 10_000, maxChars = 1800 } = {}) {
  const res = await fetchWithTimeout(url, timeoutMs);
  if (!res.ok) throw new Error(`Fetch ${url} HTTP ${res.status}`);
  const ctype = res.headers.get("content-type") || "";
  if (!/text|json|xml/i.test(ctype)) throw new Error(`Unsupported content-type: ${ctype}`);
  const raw = await res.text();
  const titleMatch = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return {
    url,
    title: titleMatch ? stripHtml(titleMatch[1]) : url,
    excerpt: stripHtml(raw).slice(0, maxChars),
    fetchedAt: new Date().toISOString(),
  };
}

export async function gatherEvidence(queries, { searchFn, maxSourcesPerQuery = 3 } = {}) {
  const evidence = [];
  const seen = new Set();
  const errors = [];

  const searchResults = await Promise.all(
    queries.map(async (query) => {
      if (searchFn) {
        try {
          return { query, items: await searchFn(query), errs: [] };
        } catch (e) {
          return { query, items: [], errs: [`${query}: ${e.message}`] };
        }
      }
      const [wikiRes, ddgRes] = await Promise.allSettled([
        searchWikipedia(query, { maxResults: 2, timeoutMs: 6000 }),
        searchDuckDuckGo(query, { maxResults: maxSourcesPerQuery, timeoutMs: 6000 }),
      ]);
      const items = [
        ...(wikiRes.status === "fulfilled" ? wikiRes.value : []),
        ...(ddgRes.status === "fulfilled" ? ddgRes.value : []),
      ];
      const errs = [];
      if (wikiRes.status === "rejected") errs.push(`wiki(${query}): ${wikiRes.reason?.message}`);
      if (ddgRes.status === "rejected") errs.push(`ddg(${query}): ${ddgRes.reason?.message}`);
      return { query, items, errs };
    })
  );

  const candidates = [];
  for (const { query, items, errs } of searchResults) {
    errors.push(...errs);
    for (const item of items.slice(0, maxSourcesPerQuery + 1)) {
      if (!seen.has(item.url)) {
        seen.add(item.url);
        candidates.push({ ...item, query });
      }
    }
  }

  // Enrich short non-Wikipedia excerpts in parallel with a tight 5s timeout
  await Promise.allSettled(
    candidates.slice(0, 8).map(async (item) => {
      if (!item.url.includes("wikipedia.org") && item.excerpt.length < 300) {
        try {
          const fetched = await fetchEvidenceUrl(item.url, { timeoutMs: 5000 });
          if (fetched.excerpt.length > item.excerpt.length) {
            item.excerpt = fetched.excerpt;
            item.title = fetched.title || item.title;
          }
        } catch {
          // keep search snippet
        }
      }
    })
  );

  for (const item of candidates) {
    if (item.excerpt) evidence.push(item);
  }
  return { evidence: evidence.slice(0, 10), errors };
}

export async function extractSearchQueries(lines) {
  const numbered = lines.map((l, i) => `${i}: ${l}`).join("\n");
  const res = await ask(
    `Extract the factual claims in this short video script that need web verification (numbers, dates, physics/tech mechanisms, historical facts).\n` +
      `Return 2 to 5 concise web search queries covering those claims.\n\nScript:\n${numbered}`,
    {
      system: "You are a precise research assistant. Generate concise search queries only.",
      schema: {
        type: "object",
        required: ["queries"],
        properties: {
          queries: { type: "array", items: { type: "string" } },
        },
      },
    }
  );
  return (res.queries || []).map((q) => q.trim()).filter(Boolean).slice(0, 3);
}

export async function verifyScript(lines, { searchFn, topicHint = "" } = {}) {
  let queries = [];
  try {
    queries = await extractSearchQueries(lines);
  } catch {
    queries = topicHint ? [topicHint] : [lines.slice(0, 2).join(" ").slice(0, 80)];
  }
  if (!queries.length && topicHint) queries = [topicHint];

  const { evidence, errors } = await gatherEvidence(queries, { searchFn });

  if (evidence.length === 0) {
    return {
      pass: false,
      flags: [
        {
          line: lines[0] || "",
          problem: `Unable to retrieve external web evidence to verify factual claims (${errors.join("; ") || "no results"}).`,
          fix: "Check internet connectivity or re-run factcheck before publishing.",
          severity: "major",
        },
      ],
      sources: [],
      evidence: [],
      queries,
    };
  }

  const numberedScript = lines.map((l, i) => `${i}: ${l}`).join("\n");
  const evidenceText = evidence
    .map((e, i) => `[E${i + 1}] URL: ${e.url}\nTitle: ${e.title}\nExcerpt: ${e.excerpt}`)
    .join("\n\n");

  const judgment = await ask(
    `Verify every factual claim in the script using ONLY the retrieved evidence below.\n` +
      `Rules:\n` +
      `- Flag severity="major" if a number, date, statistic, or technical claim contradicts the evidence, or makes a strong factual claim with zero support in the evidence.\n` +
      `- Flag severity="minor" only for harmless simplifications that remain accurate.\n` +
      `- Ignore hooks/rhetorical questions/sound words that make no factual claim.\n` +
      `- In "sources", cite ONLY exact URLs that appear in [E1..E${evidence.length}] above. Never invent URLs.\n` +
      `- Set pass=true only if there are zero major flags.\n\n` +
      `Script:\n${numberedScript}\n\nRetrieved Evidence:\n${evidenceText}`,
    {
      system: "You are a strict, evidence-grounded fact checker. Never fabricate sources.",
      schema: {
        type: "object",
        required: ["pass", "flags", "sources"],
        properties: {
          pass: { type: "boolean" },
          flags: {
            type: "array",
            items: {
              type: "object",
              required: ["line", "problem", "fix", "severity"],
              properties: {
                line: { type: "string" },
                problem: { type: "string" },
                fix: { type: "string" },
                severity: { type: "string", enum: ["major", "minor"] },
              },
            },
          },
          sources: { type: "array", items: { type: "string" } },
        },
      },
    }
  );

  const allowedUrls = new Set(evidence.map((e) => e.url));
  const verifiedSources = (judgment.sources || []).filter((u) => allowedUrls.has(u));
  if (!verifiedSources.length && evidence.length) {
    // Ground sources strictly in retrieved evidence URLs used
    verifiedSources.push(...evidence.slice(0, 3).map((e) => e.url));
  }

  const flags = judgment.flags || [];
  const hasMajor = flags.some((f) => f.severity === "major");

  return {
    pass: !hasMajor && Boolean(judgment.pass),
    flags,
    sources: verifiedSources,
    evidence: evidence.map(({ url, title, excerpt, query, fetchedAt }) => ({
      url,
      title,
      excerpt: excerpt.slice(0, 400),
      query,
      fetchedAt,
    })),
    queries,
  };
}
