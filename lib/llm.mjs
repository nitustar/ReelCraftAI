// Local AI facade for ReelCraftAI backed by Ollama (qwen3.5:4b).
// Preserves and extends ask(), work(), and costSoFar() without any Claude CLI or cloud LLM calls.

import { cfg } from "./store.mjs";
import { OllamaProvider, assertLocalModel } from "./providers/ollama.mjs";
import { createToolbox } from "./tools.mjs";

const DEFAULT_SYSTEM = "You are a sharp short-form video strategist. Be concrete.";

let _provider;
export function getProvider() {
  if (!_provider) {
    const aiCfg = cfg().ai || {};
    const endpoint = (process.env.OLLAMA_ENDPOINT || process.env.OLLAMA_BASE_URL || aiCfg.endpoint || "").trim() || undefined;
    _provider = new OllamaProvider({
      endpoint,
      model: resolveModel(process.env.OLLAMA_MODEL || aiCfg.model || cfg().models?.text),
      timeoutMs: aiCfg.timeoutMs || 120_000,
      retries: aiCfg.retries ?? 2,
    });
  }
  return _provider;
}

export function resetProvider() {
  _provider = null;
}

function resolveModel(model) {
  const aiCfg = cfg().ai || {};
  const fallback = process.env.OLLAMA_MODEL || aiCfg.model || "qwen3.5:4b";
  // Map legacy Claude model aliases from old configs if present
  if (!model || model === "sonnet" || model === "opus" || model === "haiku") {
    return assertLocalModel(fallback);
  }
  return assertLocalModel(model);
}

/**
 * Lean text or structured JSON generation via local Ollama.
 * Defaults to think=false for fast, schema-constrained responses.
 */
export async function ask(
  prompt,
  {
    schema,
    system = DEFAULT_SYSTEM,
    model,
    think = false,
    temperature = 0.3,
    timeoutMs,
    retries,
    tools,
    mcpConfig,
    numCtx,
    numPredict,
  } = {}
) {
  if (mcpConfig) {
    throw new Error("mcpConfig is no longer supported; use dedicated Playwright research module instead.");
  }
  if (tools) {
    throw new Error(`ask() no longer uses external Claude tool strings ("${tools}"); use dedicated modules or work().`);
  }

  const provider = getProvider();
  const res = await provider.chat({
    model: resolveModel(model),
    messages: [
      ...(system ? [{ role: "system", content: system }] : []),
      { role: "user", content: prompt },
    ],
    schema,
    think,
    temperature,
    timeoutMs,
    retries,
    numCtx,
    numPredict,
  });

  return schema ? res.json : res.content;
}

/**
 * Controlled multi-turn local agent loop with explicit tool permissions and workspace confinement.
 */
export async function workSession(
  prompt,
  {
    cwd,
    tools = ["read_file", "list_files", "search_files"],
    addDirs = [],
    allowCommands = [],
    model,
    maxSteps = 12,
    think = false,
    timeoutMs,
    system = "You are a precise local engineering assistant. Use the provided tools carefully within the workspace and summarize your verified result clearly when done.",
  } = {}
) {
  const provider = getProvider();
  const toolbox = createToolbox({ cwd, addDirs, tools, allowCommands });
  const activeModel = resolveModel(model);

  const messages = [
    { role: "system", content: system },
    { role: "user", content: prompt },
  ];

  let finalText = "";
  for (let step = 1; step <= maxSteps; step++) {
    const res = await provider.chat({
      model: activeModel,
      messages,
      tools: toolbox.toolDefinitions,
      think,
      temperature: 0.2,
      timeoutMs,
    });

    if (!res.toolCalls || res.toolCalls.length === 0) {
      finalText = res.content;
      break;
    }

    messages.push({
      role: "assistant",
      content: res.content || "",
      tool_calls: res.toolCalls,
    });

    for (const tc of res.toolCalls) {
      const fnName = tc.function?.name;
      let fnArgs = tc.function?.arguments || {};
      if (typeof fnArgs === "string") {
        try {
          fnArgs = JSON.parse(fnArgs);
        } catch {
          fnArgs = {};
        }
      }
      const outcome = toolbox.execute(fnName, fnArgs);
      messages.push({
        role: "tool",
        tool_name: fnName,
        content: JSON.stringify(outcome),
      });
    }

    if (step === maxSteps) {
      finalText = res.content || "Reached maximum tool execution steps.";
    }
  }

  return {
    text: finalText,
    toolLog: toolbox.getAuditLog(),
  };
}

export async function work(prompt, options = {}) {
  const session = await workSession(prompt, options);
  return session.text;
}

export function costSoFar() {
  return 0; // Local Ollama inference has zero API cost.
}

export function usageSoFar() {
  const s = getProvider().stats;
  return {
    provider: "ollama",
    model: getProvider().defaultModel,
    costUsd: 0,
    calls: s.calls,
    retries: s.retries,
    promptTokens: s.promptTokens,
    evalTokens: s.evalTokens,
    totalMs: s.totalMs,
  };
}

export async function checkAI() {
  return getProvider().checkHealth();
}
