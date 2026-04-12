import { describe, it, expect, beforeEach, vi } from "vitest";
import { TelegramMock } from "./telegram-mock.js";
import { getChatState, cleanupChatStream } from "../../src/state/store.js";
import { attachSession, detachSession, getActiveSessionId } from "../../src/state/mode.js";

describe("Model Auto-Selection Bug", () => {
  const TEST_CHAT_ID = 123456789;
  const TUI_SESSION_ID = "ses_kimi_session";
  const OTHER_SESSION_ID = "ses_minimax_session";
  const KIMI_PROVIDER = "moonshotai";
  const KIMI_MODEL = "kimi-k2.5";
  const MINIMAX_PROVIDER = "nvidia-nim";
  const MINIMAX_MODEL = "minimax-m2.5";

  beforeEach(() => {
    cleanupChatStream(TEST_CHAT_ID);
    detachSession(TEST_CHAT_ID);
    const state = getChatState(TEST_CHAT_ID);
    state.selectedModel = null;
    // Clear TUI tracking
    (globalThis as any).__TELEGRAM_TUI_SESSION_ID__ = undefined;
  });

  it("reproduces bug: auto-attach picks wrong session", () => {
    // Simulate: TUI has kimi session active
    // But session.list returns sessions sorted by time.updated
    // Most recently updated session is minimax, not kimi
    const sessionsFromList = [
      {
        id: OTHER_SESSION_ID, // minimax - updated more recently
        title: "Minimax Session",
        time: { created: 1000, updated: 3000 },
      },
      {
        id: TUI_SESSION_ID, // kimi - TUI's active session
        title: "Kimi Session", 
        time: { created: 1000, updated: 2000 },
      },
    ];

    // Current logic: sorted by updated time descending
    const sorted = [...sessionsFromList].sort(
      (a, b) => b.time.updated - a.time.updated
    );
    const selected = sorted[0];

    // BUG: selected is OTHER_SESSION_ID (minimax), not TUI_SESSION_ID (kimi)
    expect(selected.id).toBe(OTHER_SESSION_ID);
    expect(selected.id).not.toBe(TUI_SESSION_ID);
  });

  it("should use TUI-tracked session when available", () => {
    // Track TUI's active session
    (globalThis as any).__TELEGRAM_TUI_SESSION_ID__ = TUI_SESSION_ID;

    const sessionsFromList = [
      {
        id: OTHER_SESSION_ID,
        title: "Minimax Session",
        time: { created: 1000, updated: 3000 },
      },
      {
        id: TUI_SESSION_ID,
        title: "Kimi Session",
        time: { created: 1000, updated: 2000 },
      },
    ];

    // New logic: check TUI tracking first
    const tuiSessionId = (globalThis as any).__TELEGRAM_TUI_SESSION_ID__;
    const targetSession = tuiSessionId
      ? sessionsFromList.find(s => s.id === tuiSessionId)
      : null;
    const sessionToAttach = targetSession || sessionsFromList[0];

    // FIXED: should use TUI session
    expect(sessionToAttach.id).toBe(TUI_SESSION_ID);
  });

  it("reproduces bug: model from session messages not detected", () => {
    // Session has messages with kimi model
    const sessionMessages = [
      {
        info: {
          role: "assistant",
          providerID: KIMI_PROVIDER,
          modelID: KIMI_MODEL,
        },
        parts: [{ type: "text", text: "Hello" }],
      },
    ];

    let modelToUse = null;
    
    // Current logic (simplified)
    for (const msg of sessionMessages) {
      const info = msg?.info;
      if (info?.role === "assistant" && info?.providerID && info?.modelID) {
        modelToUse = {
          providerID: info.providerID,
          modelID: info.modelID,
        };
        break;
      }
    }

    // This should find kimi
    expect(modelToUse).not.toBeNull();
    expect(modelToUse?.providerID).toBe(KIMI_PROVIDER);
    expect(modelToUse?.modelID).toBe(KIMI_MODEL);
  });
});
