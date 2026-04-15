import { describe, it, expect, beforeEach, vi } from "vitest";
import { getChatState, cleanupChatStream } from "../../src/state/store.js";
import { attachSession, detachSession } from "../../src/state/mode.js";
import { setClient, warnIfNoModel } from "../../src/handlers/commands.js";

describe("Model Selection Priority", () => {
  const TEST_CHAT_ID = 123456789;
  const TEST_SESSION_ID = "test-session-priority";
  const USER_MODEL = { providerID: "nvidia-nim", modelID: "minimax-m2.5" };
  const ASSISTANT_MODEL = { providerID: "nvidia-nim", modelID: "glm-5.1" };

  let mockCtx: any;

  beforeEach(() => {
    vi.clearAllMocks();
    cleanupChatStream(TEST_CHAT_ID);
    detachSession(TEST_CHAT_ID);
    const state = getChatState(TEST_CHAT_ID);
    state.selectedModel = null;
  });

  it("should prefer user model over assistant model when both present", async () => {
    const msgs = [
      {
        info: {
          role: "assistant",
          providerID: ASSISTANT_MODEL.providerID,
          modelID: ASSISTANT_MODEL.modelID,
        },
        parts: [{ type: "text", text: "Hello from GLM" }],
      },
      {
        info: {
          role: "user",
          model: {
            providerID: USER_MODEL.providerID,
            modelID: USER_MODEL.modelID,
          },
        },
        parts: [{ type: "text", text: "Hello" }],
      },
    ];

    const mockClient = {
      session: {
        messages: vi.fn().mockResolvedValue({ data: msgs, error: null }),
      },
      config: {
        get: vi.fn().mockResolvedValue({ data: {}, error: null }),
      },
      provider: {
        list: vi.fn().mockResolvedValue({ data: { all: [] }, error: null }),
      },
    };
    setClient(mockClient as any);

    mockCtx = { chat: { id: TEST_CHAT_ID } };
    attachSession(TEST_CHAT_ID, TEST_SESSION_ID);

    await warnIfNoModel(mockCtx, TEST_CHAT_ID);

    const state = getChatState(TEST_CHAT_ID);
    expect(state.selectedModel).toEqual({
      providerID: USER_MODEL.providerID,
      modelID: USER_MODEL.modelID,
      displayName: `${USER_MODEL.providerID}/${USER_MODEL.modelID}`,
    });
  });

  it("should select assistant model if no user model present", async () => {
    const msgs = [
      {
        info: {
          role: "assistant",
          providerID: ASSISTANT_MODEL.providerID,
          modelID: ASSISTANT_MODEL.modelID,
        },
        parts: [{ type: "text", text: "Hello" }],
      },
    ];

    const mockClient = {
      session: {
        messages: vi.fn().mockResolvedValue({ data: msgs, error: null }),
      },
      config: {
        get: vi.fn().mockResolvedValue({ data: {}, error: null }),
      },
      provider: {
        list: vi.fn().mockResolvedValue({ data: { all: [] }, error: null }),
      },
    };
    setClient(mockClient as any);

    mockCtx = { chat: { id: TEST_CHAT_ID } };
    attachSession(TEST_CHAT_ID, TEST_SESSION_ID);

    await warnIfNoModel(mockCtx, TEST_CHAT_ID);

    const state = getChatState(TEST_CHAT_ID);
    expect(state.selectedModel).toEqual({
      providerID: ASSISTANT_MODEL.providerID,
      modelID: ASSISTANT_MODEL.modelID,
      displayName: `${ASSISTANT_MODEL.providerID}/${ASSISTANT_MODEL.modelID}`,
    });
  });

  it("should fall back to default model if session has no model info", async () => {
    const msgs = [
      {
        info: { role: "user" },
        parts: [{ type: "text", text: "Hello" }],
      },
    ];

    const mockClient = {
      session: {
        messages: vi.fn().mockResolvedValue({ data: msgs, error: null }),
      },
      config: {
        get: vi.fn().mockResolvedValue({
          data: { model: "nvidia-nim/minimax-m2.5" },
          error: null,
        }),
      },
      provider: {
        list: vi.fn().mockResolvedValue({
          data: {
            all: [
              {
                id: "nvidia-nim",
                name: "NVIDIA NIM",
                source: "env",
                env: [],
                options: {},
                models: { "minimax-m2.5": { name: "Minimax M2.5" } },
              },
            ],
          },
          error: null,
        }),
      },
    };
    setClient(mockClient as any);

    mockCtx = { chat: { id: TEST_CHAT_ID } };
    attachSession(TEST_CHAT_ID, TEST_SESSION_ID);

    await warnIfNoModel(mockCtx, TEST_CHAT_ID);

    const state = getChatState(TEST_CHAT_ID);
    expect(state.selectedModel).toEqual({
      providerID: "nvidia-nim",
      modelID: "minimax-m2.5",
      displayName: "Minimax M2.5",
    });
  });
});
