// The "brain" for every agent: Claude Code in headless mode (uses your Claude login, no API key).
// ask()  -> lean text/JSON call (no tools, tiny system prompt, ~1 cent)
// work() -> full agent call with tools in a working folder (video agent, fact check)
import { spawn } from "node:child_process";
import { cfg } from "./store.mjs";

function run(args, input, cwd) {
  return new Promise((resolve, reject) => {
    const p = spawn("claude", args, { cwd, shell: true, windowsHide: true });
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (code) => {
      try {
        const j = JSON.parse(out);
        if (j.is_error) return reject(new Error(j.result || "claude error"));
        resolve(j);
      } catch {
        reject(new Error(`claude exited ${code}: ${(err || out).slice(0, 800)}`));
      }
    });
    p.stdin.end(input);
  });
}

const q = (s) => `"${String(s).replace(/[\r\n]+/g, " ").replace(/%/g, " percent").replace(/"/g, '\\"')}"`; // shell:true on Windows needs quoting

export async function ask(prompt, { schema, system = "You are a sharp short-form video strategist. Be concrete.", model, tools = "", mcpConfig, allow, cwd } = {}) {
  const args = ["-p", "--output-format", "json", "--model", model || cfg().models.text, "--strict-mcp-config", "--no-session-persistence",
    "--system-prompt", q(system), "--tools", q(tools)];
  if (mcpConfig) args.push("--mcp-config", q(mcpConfig));
  const allowed = [tools, allow].filter(Boolean).join(",");
  if (allowed) args.push("--allowedTools", q(allowed));
  if (schema) args.push("--json-schema", q(JSON.stringify(schema)));
  const j = await run(args, prompt, cwd);
  log(j);
  return schema ? j.structured_output : j.result;
}

export async function work(prompt, { cwd, tools, model, addDirs = [] }) {
  const args = ["-p", "--output-format", "json", "--model", model || cfg().models.video, "--strict-mcp-config",
    "--permission-mode", "acceptEdits", "--allowedTools", q(tools)];
  for (const d of addDirs) args.push("--add-dir", q(d));
  const j = await run(args, prompt, cwd);
  log(j);
  return j.result;
}

let spent = 0;
function log(j) {
  spent += j.total_cost_usd || 0;
  if (process.env.AGENT_DEBUG) console.log(`   [claude] $${(j.total_cost_usd || 0).toFixed(3)} (run total $${spent.toFixed(2)})`);
}
export const costSoFar = () => spent;
