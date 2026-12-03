import test from "node:test";
import assert from "node:assert/strict";

import { parseViews, median, extractVideoId, computeChannelOutliers } from "../lib/research.mjs";
import { stripHtml, verifyScript } from "../lib/factcheck.mjs";

test("parseViews handles K, M, B, commas, and Indian units deterministically", () => {
  assert.equal(parseViews("1.2M views"), 1200000);
  assert.equal(parseViews("845K"), 845000);
  assert.equal(parseViews("12,340 views"), 12340);
  assert.equal(parseViews("No views"), 0);
  assert.equal(parseViews("1.5 lakh"), 150000);
  assert.equal(parseViews("2 crore"), 20000000);
  assert.equal(parseViews("not a number"), null);
});

test("computeChannelOutliers finds views >= multiple * median", () => {
  const videos = [
    { title: "Normal A", url: "https://youtube.com/shorts/aaa1111", views: 1000 },
    { title: "Normal B", url: "https://youtube.com/shorts/bbb2222", views: 1200 },
    { title: "Normal C", url: "https://youtube.com/shorts/ccc3333", views: 1100 },
    { title: "Viral D", url: "https://youtube.com/shorts/ddd4444", views: 5500 },
  ];
  assert.equal(median([1000, 1200, 1100, 5500]), 1200);
  const res = computeChannelOutliers(videos, { channel: "@test", multiple: 3, lastN: 30 });
  assert.equal(res.shortsSeen, 4);
  assert.equal(res.outliers.length, 1);
  assert.equal(res.outliers[0].id, "ddd4444");
  assert.equal(res.outliers[0].multiple, 4.6);
  assert.equal(extractVideoId("https://youtube.com/watch?v=xyz9876"), "xyz9876");
});

test("stripHtml removes scripts, styles, and tags cleanly", () => {
  const html = "<html><head><style>body{color:red}</style><script>alert(1)</script></head><body><h1>Hello</h1> <p>World &amp; Tech</p></body></html>";
  assert.equal(stripHtml(html), "Hello World & Tech");
});

test("verifyScript fails safely and never fabricates sources when no evidence is found", async () => {
  const res = await verifyScript(["The Earth has 3 moons made of titanium."], {
    searchFn: async () => [],
    topicHint: "earth moons",
  });
  assert.equal(res.pass, false);
  assert.equal(res.sources.length, 0);
  assert.equal(res.flags.some((f) => f.severity === "major"), true);
});

test("verifyScript grounds sources in retrieved evidence and flags contradicted claims with local Qwen", async () => {
  const mockEvidence = [
    {
      url: "https://example.org/bleed-hole",
      title: "Aircraft Cabin Windows - Bleed Hole",
      excerpt: "Commercial airplane cabin windows have three acrylic panes. The tiny hole in the middle pane, known as a bleed hole, balances air pressure between the cabin and the outer pane and prevents fogging or frost.",
      fetchedAt: new Date().toISOString(),
    },
  ];

  const badRes = await verifyScript(
    [
      "Look at an airplane window and you will see a tiny hole near the bottom.",
      "That hole pumps fresh oxygen directly from outside into the cabin for passengers to breathe.",
    ],
    { searchFn: async () => mockEvidence, topicHint: "airplane window hole" }
  );
  assert.equal(badRes.pass, false);
  assert.equal(badRes.flags.some((f) => f.severity === "major"), true);
  assert.ok(badRes.sources.every((u) => u === "https://example.org/bleed-hole"));

  const goodRes = await verifyScript(
    [
      "Airplane windows have three acrylic panes with a tiny bleed hole in the middle pane.",
      "That bleed hole equalizes air pressure between the cabin and the outer pane and prevents fogging.",
    ],
    { searchFn: async () => mockEvidence, topicHint: "airplane window hole" }
  );
  assert.equal(goodRes.pass, true);
  assert.deepEqual(goodRes.sources, ["https://example.org/bleed-hole"]);
});

test("Live web factcheck with Wikipedia/DuckDuckGo and local Qwen", async () => {
  const res = await verifyScript(
    [
      "Modern commercial aircraft windows use three panes of acrylic.",
      "The tiny bleed hole in the middle pane equalizes cabin pressure so the outer pane takes the load.",
    ],
    { topicHint: "airplane window bleed hole" }
  );
  assert.ok(res.evidence.length >= 1, "Expected live web evidence to be retrieved");
  assert.ok(res.sources.length >= 1, "Expected verified source URLs");
  assert.ok(res.sources.every((u) => /^https?:\/\//.test(u)));
});
