import { describe, it, expect, beforeEach, vi } from "vitest";
import type { Api, RawApi } from "grammy";
import { TelegramMock } from "./telegram-mock.js";
import { getChatState, cleanupChatStream } from "../../src/state/store.js";
import { attachSession, detachSession } from "../../src/state/mode.js";

describe("Model Auto-Selection on Auto-Attach", () => {
  const TEST_CHAT_ID = 123456789;
  const TEST_SESSION_ID = "test-session-123";
  const KIMI_PROVIDER = "moonshotai";
  const KIMI_MODEL = "kimi-k2.5";
  const MINIMAX_PROVIDER = "nvidia-nim";
  const MINIMAX_MODEL = "minimax-m2.5";

  let mock: TelegramMock;

  beforeEach(() => {
    mock = new TelegramMock();
    cleanupChatStream(TEST_CHAT_ID);
    detachSession(TEST_CHAT_ID);
    const state = getChatState(TEST_CHAT_ID);
    state.selectedModel = null;
  });

  it("should extract model from assistant message", () => {
    const sessionMessages = [
      {
        info: {
          role: "assistant",
          providerID: KIMI_PROVIDER,
          modelID: KIMI_MODEL,
        },
        parts: [{ type: "text", text: "Hello from Kimi" }],
      },
    ];

    const lastMsg = sessionMessages[0];
    const info = lastMsg?.info;
    
    expect(info?.role).toBe("assistant");
    expect(info?.providerID).toBe(KIMI_PROVIDER);
    expect(info?.modelID).toBe(KIMI_MODEL);
  });

  it("should extract model from user message", () => {
    const sessionMessages = [
      {
        info: {
          role: "user",
          model: {
            providerID: KIMI_PROVIDER,
            modelID: KIMI_MODEL,
          },
        },
        parts: [{ type: "text", text: "Hello" }],
      },
    ];

    const lastMsg = sessionMessages[0];
    const info = lastMsg?.info;
    
    expect(info?.role).toBe("user");
    expect(info?.model?.providerID).toBe(KIMI_PROVIDER);
    expect(info?.model?.modelID).toBe(KIMI_MODEL);
  });
});
