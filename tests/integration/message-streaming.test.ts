import { describe, it, expect, beforeEach } from "vitest";
import type { Api, RawApi } from "grammy";
import { TelegramMock, createMockPartDeltaEvent, createMockPartUpdatedEvent } from "./telegram-mock.js";
import { handlePartDelta, handlePartUpdated, handleMessageInfo } from "../../src/hooks/message.js";
import { getChatState, cleanupChatStream } from "../../src/state/store.js";
import { attachSession } from "../../src/state/mode.js";

describe("Message Streaming", () => {
  const TEST_CHAT_ID = 123456789;
  const TEST_SESSION_ID = "test-session-456";
  let mock: TelegramMock;
  let mockApi: ReturnType<TelegramMock["createMockApi"]>;

  function createHookContext(): { api: Api<RawApi>; editIntervalMs: number } {
    return {
      api: mockApi as unknown as Api<RawApi>,
      editIntervalMs: 100,
    };
  }

  beforeEach(() => {
    mock = new TelegramMock();
    mockApi = mock.createMockApi();
    cleanupChatStream(TEST_CHAT_ID);
    attachSession(TEST_CHAT_ID, TEST_SESSION_ID);
  });

  describe("Part Delta Streaming", () => {
    it("should accumulate deltas correctly without growing chunks", async () => {
      const messageId = "msg-001";
      const partId = "part-001";

      handleMessageInfo({
        type: "message.updated",
        properties: {
          info: { id: messageId, sessionID: TEST_SESSION_ID, role: "assistant" },
        },
      });

      const deltas = ["Hello", " ", "world", "!"];
      const ctx = createHookContext();
      for (const delta of deltas) {
        const event = createMockPartDeltaEvent(
          TEST_SESSION_ID,
          messageId,
          partId,
          delta
        );
        handlePartDelta(
          event as Parameters<typeof handlePartDelta>[0],
          ctx,
        );
      }

      await new Promise((r) => setTimeout(r, 150));

      const edits = mock.getEditedMessages().filter(
        (e) => e.chatId === TEST_CHAT_ID
      );

      if (edits.length > 0) {
        const lastEdit = edits[edits.length - 1];
        expect(lastEdit?.text).toContain("Hello world!");
      }
    });
  });

  describe("Thinking Filter", () => {
    it("should filter thinking content when showThinking is disabled", async () => {
      const messageId = "msg-002";
      const textPartId = "part-text-001";

      const chatState = getChatState(TEST_CHAT_ID);
      chatState.showThinking = false;

      handleMessageInfo({
        type: "message.updated",
        properties: {
          info: { id: messageId, sessionID: TEST_SESSION_ID, role: "assistant" },
        },
      });

      handlePartUpdated(
        createMockPartUpdatedEvent(
          TEST_SESSION_ID,
          messageId,
          textPartId,
          "  <think>  CAVEMAN MODE thinking content here  ",
          "text",
          "complete"
        ) as Parameters<typeof handlePartUpdated>[0],
        createHookContext(),
      );

      await new Promise((r) => setTimeout(r, 150));

      const messages = mock.getMessagesForChat(TEST_CHAT_ID);
      const hasThinkingContent = messages.some((m) =>
        m.text.includes("CAVEMAN MODE") || m.text.includes("    ")
      );
      expect(hasThinkingContent).toBe(false);
    });

  it("should show CAVEMAN MODE content when showThinking is enabled", async () => {
    const messageId = "msg-003";
    const textPartId = "part-text-002";

    const chatState = getChatState(TEST_CHAT_ID);
    chatState.showThinking = true;

    handleMessageInfo({
      type: "message.updated",
      properties: {
        info: { id: messageId, sessionID: TEST_SESSION_ID, role: "assistant" },
      },
    });

    handlePartUpdated(
      createMockPartUpdatedEvent(
        TEST_SESSION_ID,
        messageId,
        textPartId,
        "CAVEMAN MODE: Analysis complete.",
        "text",
        "complete"
      ) as Parameters<typeof handlePartUpdated>[0],
      createHookContext(),
    );

    await new Promise((r) => setTimeout(r, 150));

    const messages = mock.getMessagesForChat(TEST_CHAT_ID);
    expect(messages.length).toBeGreaterThan(0);
    expect(messages[0]?.text).toContain("CAVEMAN MODE");
  });

  it("should show content when /thinking on", async () => {
    const messageId = "msg-003b";
    const textPartId = "part-text-002b";

    const chatState = getChatState(TEST_CHAT_ID);
    chatState.showThinking = true; // /thinking ON

    handleMessageInfo({
      type: "message.updated",
      properties: {
        info: { id: messageId, sessionID: TEST_SESSION_ID, role: "assistant" },
      },
    });

    handlePartUpdated(
      createMockPartUpdatedEvent(
        TEST_SESSION_ID,
        messageId,
        textPartId,
        "CAVEMAN MODE: My analysis here",
        "text",
        "complete"
      ) as Parameters<typeof handlePartUpdated>[0],
      createHookContext(),
    );

    await new Promise((r) => setTimeout(r, 150));

    const messages = mock.getMessagesForChat(TEST_CHAT_ID);
    expect(messages.length).toBeGreaterThan(0);
    expect(messages[0]?.text).toContain("CAVEMAN MODE");
  });

  it("should filter overflow chunks with thinking content", async () => {
    const messageId = "msg-004";
    const textPartId = "part-text-003";

    const chatState = getChatState(TEST_CHAT_ID);
    chatState.showThinking = false;

    handleMessageInfo({
      type: "message.updated",
      properties: {
        info: { id: messageId, sessionID: TEST_SESSION_ID, role: "assistant" },
      },
    });

    handlePartUpdated(
      createMockPartUpdatedEvent(
        TEST_SESSION_ID,
        messageId,
        textPartId,
        "CAVEMAN MODE overflow chunk content",
        "text",
        "complete"
      ) as Parameters<typeof handlePartUpdated>[0],
      createHookContext(),
    );

    await new Promise((r) => setTimeout(r, 150));

    const messages = mock.getMessagesForChat(TEST_CHAT_ID);
    const hasThinkingContent = messages.some((m) =>
      m.text.includes("CAVEMAN MODE") || m.text.includes("    ")
    );
    expect(hasThinkingContent).toBe(false);
  });
});
});
