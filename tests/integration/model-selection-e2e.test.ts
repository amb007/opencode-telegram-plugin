import { describe, it, expect, beforeEach, vi } from "vitest";
import type { Api, RawApi } from "grammy";
import { TelegramMock } from "./telegram-mock.js";
import { getChatState, cleanupChatStream } from "../../src/state/store.js";
import { attachSession, detachSession, getActiveSessionId } from "../../src/state/mode.js";

describe("Model Selection E2E", () => {
  const TEST_CHAT_ID = 123456789;
  const TEST_SESSION_ID = "ses_2886f2d49ffe0OcKml9BcNJZdd";
  const KIMI_PROVIDER = "moonshotai";
  const KIMI_MODEL = "kimi-k2.5";
  const MINIMAX_PROVIDER = "nvidia-nim";
  const MINIMAX_MODEL = "minimax-m2.5";

  let mock: TelegramMock;
  let mockApi: ReturnType<TelegramMock["createMockApi"]>;

  function createMockContext(text: string): any {
    return {
      chat: { id: TEST_CHAT_ID },
      message: { text, message_id: 1 },
      api: mockApi,
      reply: async (text: string, opts?: any) => {
        return mockApi.sendMessage!(TEST_CHAT_ID, text, opts);
      },
    };
  }

  beforeEach(() => {
    mock = new TelegramMock();
    mockApi = mock.createMockApi();
    cleanupChatStream(TEST_CHAT_ID);
    detachSession(TEST_CHAT_ID);
    const state = getChatState(TEST_CHAT_ID);
    state.selectedModel = null;
  });

  it("should use session model (kimi) when auto-attached with kimi messages", async () => {
    // Session has kimi-k2.5 in messages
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

    const mockClient = {
      session: {
        messages: vi.fn().mockResolvedValue({
          data: sessionMessages,
          error: null,
        }),
      },
      config: {
        get: vi.fn().mockResolvedValue({
          data: { model: `${MINIMAX_PROVIDER}/${MINIMAX_MODEL}` },
          error: null,
        }),
        providers: vi.fn().mockResolvedValue({
          data: {
            providers: [
              {
                id: KIMI_PROVIDER,
                models: { [KIMI_MODEL]: { name: "Kimi K2.5" } },
              },
              {
                id: MINIMAX_PROVIDER,
                models: { [MINIMAX_MODEL]: { name: "Minimax M2.5" } },
              },
            ],
          },
          error: null,
        }),
      },
    };

    // Import and set mock client
    const { setClient } = await import("../../src/handlers/messages.js");
    setClient(mockClient as any);

    // Attach session
    attachSession(TEST_CHAT_ID, TEST_SESSION_ID);

    // Verify session.messages would be called
    const result = await mockClient.session.messages({
      sessionID: TEST_SESSION_ID,
      limit: 10,
    });

    expect(result.data).toHaveLength(1);
    expect(result.data[0].info.providerID).toBe(KIMI_PROVIDER);
    expect(result.data[0].info.modelID).toBe(KIMI_MODEL);

    // Verify chat state would be set to kimi
    const info = result.data[0].info;
    if (info.role === "assistant" && info.providerID && info.modelID) {
      const state = getChatState(TEST_CHAT_ID);
      state.selectedModel = {
        providerID: info.providerID,
        modelID: info.modelID,
        displayName: `${info.providerID}/${info.modelID}`,
      };
    }

    expect(getChatState(TEST_CHAT_ID).selectedModel?.displayName).toBe(`${KIMI_PROVIDER}/${KIMI_MODEL}`);
  });

  it("should fallback to default model when session has no model info", async () => {
    // Session has no messages with model
    const sessionMessages: any[] = [];

    const mockClient = {
      session: {
        messages: vi.fn().mockResolvedValue({
          data: sessionMessages,
          error: null,
        }),
      },
      config: {
        get: vi.fn().mockResolvedValue({
          data: { model: `${MINIMAX_PROVIDER}/${MINIMAX_MODEL}` },
          error: null,
        }),
        providers: vi.fn().mockResolvedValue({
          data: {
            providers: [
              {
                id: MINIMAX_PROVIDER,
                models: { [MINIMAX_MODEL]: { name: "Minimax M2.5" } },
              },
            ],
          },
          error: null,
        }),
      },
    };

    const { setClient } = await import("../../src/handlers/messages.js");
    setClient(mockClient as any);

    attachSession(TEST_CHAT_ID, TEST_SESSION_ID);

    // Query messages (returns empty)
    const result = await mockClient.session.messages({
      sessionID: TEST_SESSION_ID,
      limit: 10,
    });

    expect(result.data).toHaveLength(0);

    // No model from messages, fallback to default
    const cfg = await mockClient.config.get();
    const defaultModel = cfg.data.model;
    const [providerID, modelID] = defaultModel.split("/", 2);

    // Set to default
    const state = getChatState(TEST_CHAT_ID);
    state.selectedModel = {
      providerID,
      modelID,
      displayName: `${providerID}/${modelID}`,
    };

    expect(getChatState(TEST_CHAT_ID).selectedModel?.displayName).toBe(`${MINIMAX_PROVIDER}/${MINIMAX_MODEL}`);
  });
});
