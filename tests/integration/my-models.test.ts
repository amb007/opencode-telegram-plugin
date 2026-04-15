import { describe, it, expect, beforeEach, vi } from "vitest";
import { setClient, myModelsCommand } from "../../src/handlers/myModels.js";
import { getChatState, cleanupChatStream } from "../../src/state/store.js";

describe("/my_models command", () => {
  const TEST_CHAT_ID = 123456789;
  let mockCtx: any;
  let replies: string[];

  beforeEach(() => {
    replies = [];
    cleanupChatStream(TEST_CHAT_ID);
    mockCtx = {
      chat: { id: TEST_CHAT_ID },
      reply: async (text: string) => {
        replies.push(text);
        return { message_id: 1 };
      },
    };
  });

  it("should list connected providers", async () => {
    const mockClient = {
      provider: {
        list: vi.fn().mockResolvedValue({
          data: {
            all: [
              { id: "nvidia-nim", name: "NVIDIA NIM", models: { "minimax-m2.5": { name: "Minimax M2.5" } } },
              { id: "openai", name: "OpenAI", models: { "gpt-4o": { name: "GPT-4o" } } },
            ],
            connected: ["nvidia-nim", "openai"],
          },
          error: null,
        }),
      },
    };
    setClient(mockClient as any);

    await myModelsCommand(mockCtx);

    expect(replies.length).toBe(1);
    expect(replies[0]).toContain("NVIDIA NIM");
    expect(replies[0]).toContain("OpenAI");
    expect(replies[0]).toContain("🔹");
  });

  it("should include providers with 'free' in model name", async () => {
    const mockClient = {
      provider: {
        list: vi.fn().mockResolvedValue({
          data: {
            all: [
              { id: "free-ai", name: "Free AI", models: { "free-gpt": { name: "Free GPT" } } },
            ],
            connected: [],
          },
          error: null,
        }),
      },
    };
    setClient(mockClient as any);

    await myModelsCommand(mockCtx);

    expect(replies.length).toBe(1);
    expect(replies[0]).toContain("Free AI");
    expect(replies[0]).toContain("🆓");
  });

  it("should show no-match message when nothing qualifies", async () => {
    const mockClient = {
      provider: {
        list: vi.fn().mockResolvedValue({
          data: {
            all: [
              { id: "paid-only", name: "Paid Only", models: { "gpt-4": { name: "GPT-4" } } },
            ],
            connected: [],
          },
          error: null,
        }),
      },
    };
    setClient(mockClient as any);

    await myModelsCommand(mockCtx);

    expect(replies.length).toBe(1);
    expect(replies[0]).toContain("No providers or models match");
  });

  it("should show error on SDK failure", async () => {
    const mockClient = {
      provider: {
        list: vi.fn().mockResolvedValue({
          data: null,
          error: "Provider list failed",
        }),
      },
    };
    setClient(mockClient as any);

    await myModelsCommand(mockCtx);

    expect(replies.length).toBe(1);
    expect(replies[0]).toContain("❌ Failed to fetch models");
  });

  it("should handle provider.list() returning empty array", async () => {
    const mockClient = {
      provider: {
        list: vi.fn().mockResolvedValue({
          data: { all: [], connected: [] },
          error: null,
        }),
      },
    };
    setClient(mockClient as any);

    await myModelsCommand(mockCtx);

    expect(replies.length).toBe(1);
    expect(replies[0]).toContain("No providers or models match");
  });

  it("should mark free models with 🆓 emoji", async () => {
    const mockClient = {
      provider: {
        list: vi.fn().mockResolvedValue({
          data: {
            all: [
              {
                id: "free-provider",
                name: "Free Provider",
                models: {
                  "free-model": { name: "Completely Free Model" },
                  "paid-model": { name: "Paid Tier Model" },
                },
              },
            ],
            connected: [],
          },
          error: null,
        }),
      },
    };
    setClient(mockClient as any);

    await myModelsCommand(mockCtx);

    expect(replies.length).toBe(1);
    expect(replies[0]).toContain("🆓");
    expect(replies[0]).not.toMatch(/Paid Tier Model.*🆓/);
  });
});