import { appendFileSync } from "fs";

const DEBUG_ENABLED = process.env["TELEGRAM_PLUGIN_DEBUG"] === "true";
const DEBUG_FILE = "/tmp/telegram-plugin-debug.log";
const PERSISTENT_LOG = "/tmp/telegram-plugin-persistent.log";

export function logDebug(message: string): void {
  if (!DEBUG_ENABLED) return;

  try {
    const timestamp = new Date().toISOString();
    const logLine = `[${timestamp}] ${message}\n`;
    // Write to both regular debug log and persistent log
    appendFileSync(DEBUG_FILE, logLine);
    appendFileSync(PERSISTENT_LOG, logLine);
  } catch {
    // Silently fail if can't write
  }
}

export function getDebugLogPath(): string {
  return DEBUG_FILE;
}
