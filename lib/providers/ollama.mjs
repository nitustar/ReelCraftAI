// Local Ollama AI provider using Node.js native fetch.
// Strictly local-only: blocks cloud model tags (e.g. ":cloud") and non-local endpoints by default.

const DEFAULT_ENDPOINT = "http://127.0.0.1:11434";
const DEFAULT_MODEL = "qwen3.5:4b";

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export function resolveEndpoint(endpoint) {
  const raw = (endpoint || process.env.OLLAMA_HOST || DEFAULT_ENDPOINT).trim().replace(/\/+$/, "");
  const url = new URL(raw.includes("://") ? raw : `http://${raw}`);
  if (!LOCAL_HOSTS.has(url.hostname) && process.env.OLLAMA_ALLOW_REMOTE !== "1") {
    throw new Error(`Refusing non-local AI endpoint "${url.origin}". Inference must stay local.`);
  }
  return url.origin;
}

export function assertLocalModel(model) {
  const m = (model || DEFAULT_MODEL).trim();
  if (!m) throw new Error("AI model name cannot be empty.");
  if (/:cloud\b/i.test(m) || /^cloud\//i.test(m)) {
    throw new Error(`Refusing cloud model "${m}". Only local Ollama models are permitted.`);
  }
  return m;
}

/**
 * Lightweight recursive JSON Schema validator covering the subset used across ReelCraftAI.
 * Returns null if valid, or a descriptive error string.
 */
export function validateSchema(value, schema, path = "$") {
  if (!schema || typeof schema !== "object") return null;

  if (schema.enum && !schema.enum.includes(value)) {
    return `${path}: expected one of [${schema.enum.join(", ")}], got ${JSON.stringify(value)}`;
  }

  const t = schema.type;
  if (t === "string") {
    if (typeof value !== "string") return `${path}: expected string, got ${typeof value}`;
    return null;
  }
  if (t === "integer") {
    if (typeof value !== "number" || !Number.isInteger(value)) {
      return `${path}: expected integer, got ${JSON.stringify(value)}`;
    }
    return null;
  }
  if (t === "number") {
    if (typeof value !== "number" || Number.isNaN(value)) {
      return `${path}: expected number, got ${JSON.stringify(value)}`;
    }
    return null;
  }
  if (t === "boolean") {
    if (typeof value !== "boolean") return `${path}: expected boolean, got ${typeof value}`;
    return null;
  }
  if (t === "array") {
    if (!Array.isArray(value)) return `${path}: expected array, got ${typeof value}`;
    if (schema.items) {
      for (let i = 0; i < value.length; i++) {
        const err = validateSchema(value[i], schema.items, `${path}[${i}]`);
        if (err) return err;
      }
    }
    return null;
  }
  if (t === "object" || schema.properties || schema.required) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return `${path}: expected object, got ${Array.isArray(value) ? "array" : typeof value}`;
    }
    if (Array.isArray(schema.required)) {
      for (const req of schema.required) {
        if (!(req in value) || value[req] === undefined) {
          return `${path}: missing required property "${req}"`;
        }
      }
    }
    if (schema.properties) {
      for (const [key, propSchema] of Object.entries(schema.properties)) {
        if (key in value && value[key] !== undefined) {
          const err = validateSchema(value[key], propSchema, `${path}.${key}`);
          if (err) return err;
        }
      }
      if (schema.additionalProperties === false) {
        for (const key of Object.keys(value)) {
          if (!(key in schema.properties)) {
            return `${path}: unexpected property "${key}"`;
          }
        }
      }
    }
    return null;
  }

  return null;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function stripJsonFence(text) {
  const s = String(text || "").trim();
  const fence = s.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fence ? fence[1].trim() : s;
}

export class OllamaProvider {
  constructor({ endpoint, model = DEFAULT_MODEL, timeoutMs = 120_000, retries = 2 } = {}) {
    this.endpoint = resolveEndpoint(endpoint);
    this.defaultModel = assertLocalModel(model);
    this.timeoutMs = timeoutMs;
    this.retries = retries;
    this.stats = {
      calls: 0,
      retries: 0,
      promptTokens: 0,
      evalTokens: 0,
      totalMs: 0,
      logs: [],
    };
  }

  _recordLog(entry) {
    this.stats.logs.push(entry);
    if (this.stats.logs.length > 100) this.stats.logs.shift();
    if (process.env.AGENT_DEBUG) {
      console.log(
        `   [ollama:${entry.model}] ${entry.ms}ms | in=${entry.promptTokens} out=${entry.evalTokens}` +
          (entry.schema ? " | schema=ok" : "") +
          (entry.attempt > 1 ? ` | attempt=${entry.attempt}` : "")
      );
    }
  }

  async _post(path, body, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${this.endpoint}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const text = await res.text();
      if (!res.ok) {
        const err = new Error(`Ollama HTTP ${res.status}: ${text.slice(0, 400)}`);
        err.status = res.status;
        throw err;
      }
      return JSON.parse(text);
    } catch (err) {
      if (err.name === "AbortError") {
        const tErr = new Error(`Ollama request timed out after ${timeoutMs}ms`);
        tErr.retryable = true;
        throw tErr;
      }
      if (err.status >= 500 || err.code === "ECONNREFUSED" || err.cause?.code === "ECONNREFUSED" || err.name === "TypeError") {
        err.retryable = true;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  async chat({
    messages,
    model,
    schema,
    tools,
    think = false,
    temperature = 0.3,
    numCtx,
    numPredict,
    timeoutMs,
    retries,
  }) {
    const activeModel = assertLocalModel(model || this.defaultModel);
    const maxAttempts = 1 + (retries ?? this.retries);
    const activeTimeout = timeoutMs ?? this.timeoutMs;

    const currentMessages = [...messages];
    let lastError;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const t0 = performance.now();
      try {
        const options = { temperature };
        if (numCtx) options.num_ctx = numCtx;
        if (numPredict) options.num_predict = numPredict;

        const payload = {
          model: activeModel,
          messages: currentMessages,
          stream: false,
          think: Boolean(think),
          options,
        };
        if (schema) payload.format = schema;
        if (tools?.length) payload.tools = tools;

        const data = await this._post("/api/chat", payload, activeTimeout);
        const ms = Math.round(performance.now() - t0);
        const promptTokens = data.prompt_eval_count || 0;
        const evalTokens = data.eval_count || 0;

        this.stats.calls += 1;
        this.stats.promptTokens += promptTokens;
        this.stats.evalTokens += evalTokens;
        this.stats.totalMs += ms;

        const msg = data.message || {};
        const rawText = String(msg.content ?? "").trim();

        if (tools?.length && Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
          this._recordLog({ at: new Date().toISOString(), model: activeModel, ms, promptTokens, evalTokens, schema: false, attempt, toolCalls: msg.tool_calls.length });
          return { message: msg, content: rawText, toolCalls: msg.tool_calls, raw: data };
        }

        if (!rawText) {
          const emptyErr = new Error("Ollama returned empty message content");
          emptyErr.retryable = true;
          throw emptyErr;
        }

        if (schema) {
          let parsed;
          try {
            parsed = JSON.parse(stripJsonFence(rawText));
          } catch (parseErr) {
            lastError = new Error(`Invalid JSON from ${activeModel}: ${parseErr.message}`);
            if (attempt < maxAttempts) {
              this.stats.retries += 1;
              currentMessages.push(
                { role: "assistant", content: rawText },
                { role: "user", content: `Your previous output was not valid JSON (${parseErr.message}). Output ONLY valid JSON matching the schema.` }
              );
              await sleep(250 * attempt);
              continue;
            }
            throw lastError;
          }

          const schemaErr = validateSchema(parsed, schema);
          if (schemaErr) {
            lastError = new Error(`JSON schema mismatch (${schemaErr})`);
            if (attempt < maxAttempts) {
              this.stats.retries += 1;
              currentMessages.push(
                { role: "assistant", content: rawText },
                { role: "user", content: `Your JSON failed schema validation: ${schemaErr}. Return corrected JSON matching the schema.` }
              );
              await sleep(250 * attempt);
              continue;
            }
            throw lastError;
          }

          this._recordLog({ at: new Date().toISOString(), model: activeModel, ms, promptTokens, evalTokens, schema: true, attempt });
          return { message: msg, content: rawText, json: parsed, raw: data };
        }

        this._recordLog({ at: new Date().toISOString(), model: activeModel, ms, promptTokens, evalTokens, schema: false, attempt });
        return { message: msg, content: rawText, toolCalls: [], raw: data };
      } catch (err) {
        lastError = err;
        if (attempt < maxAttempts && (err.retryable || err.status >= 500)) {
          this.stats.retries += 1;
          await sleep(400 * attempt + Math.floor(Math.random() * 150));
          continue;
        }
        throw err;
      }
    }

    throw lastError;
  }

  async listModels() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(`${this.endpoint}/api/tags`, { signal: controller.signal });
      if (!res.ok) throw new Error(`Ollama /api/tags HTTP ${res.status}`);
      const j = await res.json();
      return (j.models || []).map((m) => m.name);
    } finally {
      clearTimeout(timer);
    }
  }

  async checkHealth(requiredModel = this.defaultModel) {
    const model = assertLocalModel(requiredModel);
    const models = await this.listModels();
    const hasModel = models.some((m) => m === model || m.startsWith(model + ":"));
    return {
      ok: hasModel,
      endpoint: this.endpoint,
      requiredModel: model,
      installedModels: models.filter((m) => !/:cloud\b/i.test(m)),
    };
  }
}
