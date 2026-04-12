import { appendFileSync } from "fs";

const DEBUG_ENABLED = process.env["TELEGRAM_PLUGIN_DEBUG"] === "true";
const DEBUG_FILE = "/tmp/telegram-plugin-debug.log";

export function logDebug(message: string): void {
  if (!DEBUG_ENABLED) return;

  try {
    const timestamp = new Date().toISOString();
    appendFileSync(DEBUG_FILE, `[${timestamp}] ${message}\n`);
  } catch {
    // Silently fail if can't write
  }
}

export function getDebugLogPath(): string {
  return DEBUG_FILE;
}
