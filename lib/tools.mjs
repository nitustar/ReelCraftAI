// Controlled local tool execution layer for agentic work() sessions.
// Enforces path confinement, blocks sensitive files (.env, .git, tokens),
// and restricts command execution to explicit non-shell binary/subcommand allowlists.

import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, realpathSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve, relative, basename, dirname } from "node:path";

const FORBIDDEN_PATH_PATTERNS = [
  /(^|[\\/])\.env($|\.)/i,
  /(^|[\\/])\.git([\\/]|$)/i,
  /youtube-token\.json$/i,
  /credentials.*\.json$/i,
  /(^|[\\/])node_modules([\\/]|$)/i,
];

const BLOCKED_BINARIES = new Set([
  "rm", "rmdir", "mv", "dd", "mkfs", "sudo", "su", "doas",
  "curl", "wget", "ssh", "scp", "sftp", "nc", "ncat",
  "chmod", "chown", "kill", "pkill", "killall",
  "sh", "bash", "zsh", "fish", "cmd", "powershell", "pwsh",
  "osascript", "launchctl", "schtasks", "python", "python3",
]);

function isInside(baseDir, targetPath) {
  const rel = relative(baseDir, targetPath);
  return rel === "" || (!rel.startsWith("..") && !rel.includes(":"));
}

function canonicalExistingAncestor(targetPath) {
  let cur = resolve(targetPath);
  const tail = [];
  while (!existsSync(cur)) {
    const parent = dirname(cur);
    if (parent === cur) break;
    tail.unshift(basename(cur));
    cur = parent;
  }
  const realBase = existsSync(cur) ? realpathSync(cur) : cur;
  return resolve(realBase, ...tail);
}

export function resolveSafePath(rawPath, allowedRoots, { allowMissing = false } = {}) {
  if (!rawPath || typeof rawPath !== "string") {
    throw new Error("Path must be a non-empty string.");
  }
  const candidate = resolve(allowedRoots[0], rawPath);
  const canonical = canonicalExistingAncestor(candidate);

  const permitted = allowedRoots.some((root) => {
    const realRoot = existsSync(root) ? realpathSync(root) : resolve(root);
    return isInside(realRoot, canonical);
  });
  if (!permitted) {
    throw new Error(`Access denied: "${rawPath}" escapes permitted workspace directories.`);
  }

  for (const pat of FORBIDDEN_PATH_PATTERNS) {
    if (pat.test(canonical)) {
      throw new Error(`Access denied: "${rawPath}" matches protected file pattern.`);
    }
  }

  if (!allowMissing && !existsSync(canonical)) {
    throw new Error(`File not found: "${rawPath}"`);
  }
  return canonical;
}

const TOOL_ALIASES = {
  Read: "read_file",
  Write: "write_file",
  Edit: "edit_file",
  Glob: "list_files",
  Grep: "search_files",
  read_file: "read_file",
  write_file: "write_file",
  edit_file: "edit_file",
  list_files: "list_files",
  search_files: "search_files",
  run_command: "run_command",
};

/**
 * Parse legacy Claude-style tool strings ("Read,Edit,Bash(node:*)") or arrays
 * into canonical tool names and command prefix allowlists.
 */
export function parseToolPermissions(toolsSpec, extraCommands = []) {
  const items = Array.isArray(toolsSpec)
    ? toolsSpec
    : String(toolsSpec || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);

  const enabled = new Set();
  const cmdRules = [...extraCommands];

  for (const item of items) {
    const bashMatch = item.match(/^Bash\(([^)]+)\)$/i);
    if (bashMatch) {
      enabled.add("run_command");
      const rule = bashMatch[1].replace(/:\*$/, "").trim();
      if (rule) cmdRules.push(rule);
      continue;
    }
    const mapped = TOOL_ALIASES[item];
    if (mapped) enabled.add(mapped);
  }

  return { enabled, cmdRules };
}

function walkFiles(dir, root, out = [], depth = 0) {
  if (depth > 5 || out.length >= 250) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === "node_modules" || entry.name.startsWith(".env")) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, root, out, depth + 1);
    else out.push(relative(root, full));
    if (out.length >= 250) break;
  }
  return out;
}

export function createToolbox({ cwd, addDirs = [], tools = ["read_file", "list_files", "search_files"], allowCommands = [] }) {
  const root = resolve(cwd || process.cwd());
  const allowedRoots = [root, ...addDirs.map((d) => resolve(d))];
  const { enabled, cmdRules } = parseToolPermissions(tools, allowCommands);
  const auditLog = [];

  const handlers = {
    read_file({ path, start_line = 1, end_line = 250 }) {
      const abs = resolveSafePath(path, allowedRoots);
      if (statSync(abs).isDirectory()) throw new Error(`"${path}" is a directory, not a file.`);
      const lines = readFileSync(abs, "utf8").split(/\r?\n/);
      const s = Math.max(1, Number(start_line) || 1);
      const e = Math.min(lines.length, Number(end_line) || s + 249);
      return {
        path: relative(root, abs),
        totalLines: lines.length,
        range: [s, e],
        content: lines.slice(s - 1, e).map((l, idx) => `${s + idx}: ${l}`).join("\n"),
      };
    },

    write_file({ path, content }) {
      const abs = resolveSafePath(path, allowedRoots, { allowMissing: true });
      if (typeof content !== "string") throw new Error("content must be a string.");
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, content, "utf8");
      return { written: relative(root, abs), bytes: Buffer.byteLength(content, "utf8") };
    },

    edit_file({ path, target, replacement }) {
      const abs = resolveSafePath(path, allowedRoots);
      if (typeof target !== "string" || !target) throw new Error("target must be a non-empty string.");
      if (typeof replacement !== "string") throw new Error("replacement must be a string.");
      const orig = readFileSync(abs, "utf8");
      if (!orig.includes(target)) {
        throw new Error(`Target snippet not found in "${path}".`);
      }
      const occurrences = orig.split(target).length - 1;
      const updated = orig.split(target).join(replacement);
      writeFileSync(abs, updated, "utf8");
      return { edited: relative(root, abs), replacements: occurrences };
    },

    list_files({ dir = "." } = {}) {
      const abs = resolveSafePath(dir, allowedRoots);
      return { root: relative(root, abs) || ".", files: walkFiles(abs, abs) };
    },

    search_files({ query, dir = "." }) {
      if (!query || typeof query !== "string") throw new Error("query must be a non-empty string.");
      const abs = resolveSafePath(dir, allowedRoots);
      const files = walkFiles(abs, abs);
      const hits = [];
      for (const rel of files) {
        const f = join(abs, rel);
        try {
          if (statSync(f).size > 512_000) continue;
          const lines = readFileSync(f, "utf8").split(/\r?\n/);
          for (let i = 0; i < lines.length; i++) {
            if (lines[i].includes(query)) {
              hits.push({ file: rel, line: i + 1, text: lines[i].slice(0, 160) });
              if (hits.length >= 40) return { hits, truncated: true };
            }
          }
        } catch {
          // ignore unreadable binary files
        }
      }
      return { hits, truncated: false };
    },

    run_command({ command, args = [] }) {
      if (!command || typeof command !== "string") throw new Error("command must be a non-empty string.");
      if (!Array.isArray(args) || args.some((a) => typeof a !== "string")) {
        throw new Error("args must be an array of strings.");
      }
      const bin = basename(command);
      if (BLOCKED_BINARIES.has(bin) || /[;&|`$<>]/.test(command)) {
        throw new Error(`Command "${command}" is blocked by security policy.`);
      }
      const fullLine = [bin, ...args].join(" ").trim();
      const ruleAllowed = cmdRules.some((rule) => fullLine === rule || fullLine.startsWith(rule + " "));
      if (!ruleAllowed) {
        throw new Error(`Command "${fullLine}" is not in allowed commands: [${cmdRules.join(", ")}]`);
      }
      for (const a of args) {
        if (/(^|[\\/])\.env|\.\./.test(a)) {
          throw new Error(`Argument "${a}" rejected by path safety policy.`);
        }
      }
      const out = execFileSync(command, args, {
        cwd: root,
        shell: false,
        encoding: "utf8",
        timeout: 60_000,
        maxBuffer: 1024 * 1024,
      });
      return { exitCode: 0, output: String(out || "").slice(0, 4000) };
    },
  };

  const schemas = {
    read_file: {
      type: "function",
      function: {
        name: "read_file",
        description: "Read lines from a file inside the allowed workspace.",
        parameters: {
          type: "object",
          required: ["path"],
          properties: {
            path: { type: "string", description: "Relative path from workspace root" },
            start_line: { type: "integer" },
            end_line: { type: "integer" },
          },
        },
      },
    },
    write_file: {
      type: "function",
      function: {
        name: "write_file",
        description: "Create or overwrite a file inside the allowed workspace.",
        parameters: {
          type: "object",
          required: ["path", "content"],
          properties: {
            path: { type: "string" },
            content: { type: "string" },
          },
        },
      },
    },
    edit_file: {
      type: "function",
      function: {
        name: "edit_file",
        description: "Replace an exact target snippet inside an existing workspace file.",
        parameters: {
          type: "object",
          required: ["path", "target", "replacement"],
          properties: {
            path: { type: "string" },
            target: { type: "string" },
            replacement: { type: "string" },
          },
        },
      },
    },
    list_files: {
      type: "function",
      function: {
        name: "list_files",
        description: "List files inside the allowed workspace directory.",
        parameters: {
          type: "object",
          properties: { dir: { type: "string" } },
        },
      },
    },
    search_files: {
      type: "function",
      function: {
        name: "search_files",
        description: "Search for a literal substring across workspace text files.",
        parameters: {
          type: "object",
          required: ["query"],
          properties: {
            query: { type: "string" },
            dir: { type: "string" },
          },
        },
      },
    },
    run_command: {
      type: "function",
      function: {
        name: "run_command",
        description: `Execute an allowlisted command without a shell. Allowed prefixes: ${cmdRules.join(", ") || "none"}`,
        parameters: {
          type: "object",
          required: ["command", "args"],
          properties: {
            command: { type: "string" },
            args: { type: "array", items: { type: "string" } },
          },
        },
      },
    },
  };

  return {
    toolDefinitions: [...enabled].map((name) => schemas[name]).filter(Boolean),
    execute(name, args = {}) {
      const canonicalName = TOOL_ALIASES[name] || name;
      const started = new Date().toISOString();
      if (!enabled.has(canonicalName) || !handlers[canonicalName]) {
        const errRes = { ok: false, error: `Tool "${name}" is not permitted in this session.` };
        auditLog.push({ at: started, tool: name, args, ...errRes });
        return errRes;
      }
      try {
        const result = handlers[canonicalName](args || {});
        const entry = { ok: true, result };
        auditLog.push({ at: started, tool: canonicalName, args, ok: true });
        return entry;
      } catch (err) {
        const errRes = { ok: false, error: err.message };
        auditLog.push({ at: started, tool: canonicalName, args, ...errRes });
        return errRes;
      }
    },
    getAuditLog() {
      return [...auditLog];
    },
  };
}
