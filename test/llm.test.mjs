import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { OllamaProvider, assertLocalModel, resolveEndpoint, validateSchema } from "../lib/providers/ollama.mjs";
import { createToolbox } from "../lib/tools.mjs";
import { ask, workSession, costSoFar, usageSoFar, checkAI } from "../lib/llm.mjs";

test("assertLocalModel rejects cloud models and accepts local qwen3.5:4b", () => {
  assert.equal(assertLocalModel("qwen3.5:4b"), "qwen3.5:4b");
  assert.throws(() => assertLocalModel("glm-5.3-flash:cloud"), /cloud model/i);
  assert.throws(() => assertLocalModel("cloud/some-model"), /cloud model/i);
});

test("resolveEndpoint rejects remote endpoints by default", () => {
  assert.equal(resolveEndpoint("http://127.0.0.1:11434/"), "http://127.0.0.1:11434");
  assert.equal(resolveEndpoint("http://localhost:11434"), "http://localhost:11434");
  assert.throws(() => resolveEndpoint("https://api.openai.com/v1"), /non-local/i);
});

test("validateSchema checks required fields, types, enums, and additionalProperties", () => {
  const schema = {
    type: "object",
    required: ["title", "count", "severity", "tags"],
    additionalProperties: false,
    properties: {
      title: { type: "string" },
      count: { type: "integer" },
      severity: { type: "string", enum: ["minor", "major"] },
      tags: { type: "array", items: { type: "string" } },
    },
  };
  assert.equal(validateSchema({ title: "Ok", count: 2, severity: "minor", tags: ["tech"] }, schema), null);
  assert.match(validateSchema({ title: "Ok", count: 2.5, severity: "minor", tags: [] }, schema), /expected integer/);
  assert.match(validateSchema({ title: "Ok", count: 2, severity: "bad", tags: [] }, schema), /expected one of/);
  assert.match(validateSchema({ title: "Ok", count: 2, severity: "minor", tags: [], extra: 1 }, schema), /unexpected property/);
});

test("OllamaProvider retries invalid JSON and recovers with schema repair", async () => {
  let hits = 0;
  const srv = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      hits += 1;
      res.writeHead(200, { "Content-Type": "application/json" });
      if (hits === 1) {
        res.end(JSON.stringify({ message: { content: "not json" }, prompt_eval_count: 10, eval_count: 5 }));
      } else {
        res.end(JSON.stringify({ message: { content: '{"ok":true,"n":3}' }, prompt_eval_count: 15, eval_count: 8 }));
      }
    });
  });

  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const { port } = srv.address();
  try {
    const p = new OllamaProvider({ endpoint: `http://127.0.0.1:${port}`, retries: 2 });
    const out = await p.chat({
      messages: [{ role: "user", content: "hi" }],
      schema: { type: "object", required: ["ok", "n"], properties: { ok: { type: "boolean" }, n: { type: "integer" } } },
    });
    assert.deepEqual(out.json, { ok: true, n: 3 });
    assert.equal(hits, 2);
    assert.equal(p.stats.retries, 1);
  } finally {
    srv.close();
  }
});

test("createToolbox enforces path confinement, protected files, and command allowlist", () => {
  const dir = mkdtempSync(join(tmpdir(), "reelcraft-tools-"));
  try {
    writeFileSync(join(dir, "sample.txt"), "hello world\nsecond line\n", "utf8");
    writeFileSync(join(dir, ".env"), "SECRET=123\n", "utf8");

    const tb = createToolbox({
      cwd: dir,
      tools: "Read,Edit,Write,Glob,Grep,Bash(node:*)",
    });

    const readOk = tb.execute("read_file", { path: "sample.txt" });
    assert.equal(readOk.ok, true);
    assert.match(readOk.result.content, /hello world/);

    const envBlocked = tb.execute("read_file", { path: ".env" });
    assert.equal(envBlocked.ok, false);
    assert.match(envBlocked.error, /protected file/i);

    const escapeBlocked = tb.execute("read_file", { path: "../etc/passwd" });
    assert.equal(escapeBlocked.ok, false);
    assert.match(escapeBlocked.error, /escapes permitted/i);

    const rmBlocked = tb.execute("run_command", { command: "rm", args: ["-rf", "."] });
    assert.equal(rmBlocked.ok, false);
    assert.match(rmBlocked.error, /blocked by security policy/i);

    const nodeOk = tb.execute("run_command", { command: process.execPath, args: ["-e", "console.log('safe')"] });
    assert.equal(nodeOk.ok, true);
    assert.equal(nodeOk.result.output.trim(), "safe");

    const editOk = tb.execute("edit_file", { path: "sample.txt", target: "world", replacement: "local" });
    assert.equal(editOk.ok, true);
    assert.match(readFileSync(join(dir, "sample.txt"), "utf8"), /hello local/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Live Ollama qwen3.5:4b integration: checkAI, ask() JSON schema, workSession(), costSoFar()", async () => {
  const health = await checkAI();
  assert.equal(health.ok, true, `Expected qwen3.5:4b in Ollama, got: ${JSON.stringify(health)}`);

  const structured = await ask("Give one short tech video topic about QR codes.", {
    schema: {
      type: "object",
      required: ["topic", "hook", "estimated_seconds"],
      additionalProperties: false,
      properties: {
        topic: { type: "string" },
        hook: { type: "string" },
        estimated_seconds: { type: "integer" },
      },
    },
  });
  assert.equal(typeof structured.topic, "string");
  assert.equal(typeof structured.hook, "string");
  assert.equal(Number.isInteger(structured.estimated_seconds), true);

  const dir = mkdtempSync(join(tmpdir(), "reelcraft-work-"));
  try {
    writeFileSync(join(dir, "notes.txt"), "STATUS=PENDING\n", "utf8");
    const session = await workSession(
      'Read "notes.txt" using read_file, then edit "notes.txt" using edit_file to replace "PENDING" with "READY", then reply with "UPDATED".',
      { cwd: dir, tools: ["read_file", "edit_file", "list_files"], maxSteps: 6 }
    );
    assert.match(readFileSync(join(dir, "notes.txt"), "utf8"), /STATUS=READY/);
    assert.equal(session.toolLog.some((e) => e.tool === "edit_file" && e.ok), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  assert.equal(costSoFar(), 0);
  const usage = usageSoFar();
  assert.equal(usage.provider, "ollama");
  assert.equal(usage.costUsd, 0);
  assert.ok(usage.calls >= 2);
});
