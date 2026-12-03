// Structured, secret-redacting logger for ReelCraftAI.
// Never logs .env tokens, OAuth refresh tokens, or API keys.

const SECRET_KEYS = [
  "YT_API_KEY",
  "YT_CLIENT_ID",
  "YT_CLIENT_SECRET",
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_CHAT_ID",
];

export function redactSecrets(input) {
  let out = String(input ?? "");
  for (const [k, v] of Object.entries(process.env)) {
    if ((SECRET_KEYS.includes(k) || /(TOKEN|SECRET|KEY|PASSWORD)/i.test(k)) && v && v.length >= 6) {
      out = out.split(v).join(`[REDACTED:${k}]`);
    }
  }
  return out;
}

export function logInfo(scope, msg) {
  console.log(`[${new Date().toISOString()}] [${scope}] ${redactSecrets(msg)}`);
}

export function logWarn(scope, msg) {
  console.warn(`[${new Date().toISOString()}] [${scope}] WARN: ${redactSecrets(msg)}`);
}

export function logError(scope, msg) {
  console.error(`[${new Date().toISOString()}] [${scope}] ERROR: ${redactSecrets(msg)}`);
}
