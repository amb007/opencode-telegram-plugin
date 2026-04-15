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
    it("should filter reasoning parts when showThinking is disabled", async () => {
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

      // Reasoning part should be filtered when showThinking=false
      handlePartUpdated(
        createMockPartUpdatedEvent(
          TEST_SESSION_ID,
          messageId,
          textPartId,
          "CAVEMAN MODE thinking content here",
          "reasoning",
          "complete"
        ) as Parameters<typeof handlePartUpdated>[0],
        createHookContext(),
      );

      await new Promise((r) => setTimeout(r, 150));

      const messages = mock.getMessagesForChat(TEST_CHAT_ID);
      expect(messages.length).toBe(0);
    });

    it("should show reasoning parts when showThinking is enabled", async () => {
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
          "reasoning",
          "complete"
        ) as Parameters<typeof handlePartUpdated>[0],
        createHookContext(),
      );

      await new Promise((r) => setTimeout(r, 150));

      const messages = mock.getMessagesForChat(TEST_CHAT_ID);
      expect(messages.length).toBeGreaterThan(0);
      expect(messages[0]?.text).toContain("CAVEMAN MODE");
    });

    it("should not filter text parts based on content - SDK part.type only", async () => {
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

      // Text part with "CAVEMAN MODE" content - should NOT be filtered
      // We rely on SDK part.type only, not content patterns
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
      // Text part should be sent (not filtered) even with thinking-like content
      const hasContent = messages.some((m) => m.text.includes("CAVEMAN MODE"));
    expect(hasContent).toBe(true);
  });

  it("should allow text even when reasoning was blocked for same message", async () => {
    const messageId = "msg-005";
    const reasoningPartId = "part-reasoning-001";
    const textPartId = "part-text-004";

    const chatState = getChatState(TEST_CHAT_ID);
    chatState.showThinking = false;

    handleMessageInfo({
      type: "message.updated",
      properties: {
        info: { id: messageId, sessionID: TEST_SESSION_ID, role: "assistant" },
      },
    });

    // First: reasoning part arrives - should be blocked
    handlePartUpdated(
      createMockPartUpdatedEvent(
        TEST_SESSION_ID,
        messageId,
        reasoningPartId,
        "Internal reasoning about the task...",
        "reasoning",
        "complete"
      ) as Parameters<typeof handlePartUpdated>[0],
      createHookContext(),
    );

    await new Promise((r) => setTimeout(r, 50));

    // Second: text part for same message arrives - should be ALLOWED
    handlePartUpdated(
      createMockPartUpdatedEvent(
        TEST_SESSION_ID,
        messageId,
        textPartId,
        "The final answer is 42",
        "text",
        "complete"
      ) as Parameters<typeof handlePartUpdated>[0],
      createHookContext(),
    );

    await new Promise((r) => setTimeout(r, 150));

    const messages = mock.getMessagesForChat(TEST_CHAT_ID);
    // Text should be sent even though reasoning was blocked
    expect(messages.length).toBe(1);
    // Default caveman is "off" → suffix is "🗣️"
    expect(messages[0].text).toBe("The final answer is 42 🗣️");
  });

  it("should preserve reasoning content when text arrives after reasoning", async () => {
    const messageId = "msg-006";
    const reasoningPartId = "part-reasoning-002";
    const textPartId = "part-text-005";

    const chatState = getChatState(TEST_CHAT_ID);
    chatState.showThinking = true;

    handleMessageInfo({
      type: "message.updated",
      properties: {
        info: { id: messageId, sessionID: TEST_SESSION_ID, role: "assistant" },
      },
    });

    // First: reasoning part arrives
    handlePartUpdated(
      createMockPartUpdatedEvent(
        TEST_SESSION_ID,
        messageId,
        reasoningPartId,
        "Let me think about this problem...",
        "reasoning",
        "complete"
      ) as Parameters<typeof handlePartUpdated>[0],
      createHookContext(),
    );

    await new Promise((r) => setTimeout(r, 100));

    // Second: text part with answer arrives (same messageID)
    handlePartUpdated(
      createMockPartUpdatedEvent(
        TEST_SESSION_ID,
        messageId,
        textPartId,
        "The answer is 42",
        "text",
        "complete"
      ) as Parameters<typeof handlePartUpdated>[0],
      createHookContext(),
    );

    await new Promise((r) => setTimeout(r, 200));

    const messages = mock.getMessagesForChat(TEST_CHAT_ID);
    // Should have TWO messages: reasoning and answer
    expect(messages.length).toBe(2);

    // First message should contain reasoning content
    const firstMessage = messages[0];
    expect(firstMessage.text).toContain("think about this problem");
    // Should NOT contain the answer (verifying reasoning content wasn't overwritten)
    expect(firstMessage.text).not.toContain("The answer is 42");

    // Second message should be answer
    const secondMessage = messages[1];
    expect(secondMessage.text).toContain("The answer is 42");
    // Should NOT contain reasoning content
    expect(secondMessage.text).not.toContain("think about this problem");
  });

  it("should show answer when thinking is off (regression test)", async () => {
    const messageId = "msg-007";
    const reasoningPartId = "part-reasoning-003";
    const textPartId = "part-text-006";

    const chatState = getChatState(TEST_CHAT_ID);
    chatState.showThinking = false;

    handleMessageInfo({
      type: "message.updated",
      properties: {
        info: { id: messageId, sessionID: TEST_SESSION_ID, role: "assistant" },
      },
    });

    // Reasoning arrives - should be blocked
    handlePartUpdated(
      createMockPartUpdatedEvent(
        TEST_SESSION_ID,
        messageId,
        reasoningPartId,
        "Internal thought process",
        "reasoning",
        "complete"
      ) as Parameters<typeof handlePartUpdated>[0],
      createHookContext(),
    );

    await new Promise((r) => setTimeout(r, 50));

    // Text arrives - should NOT be blocked (regression test)
    handlePartUpdated(
      createMockPartUpdatedEvent(
        TEST_SESSION_ID,
        messageId,
        textPartId,
        "Here is the answer: 4225",
        "text",
        "complete"
      ) as Parameters<typeof handlePartUpdated>[0],
      createHookContext(),
    );

    await new Promise((r) => setTimeout(r, 150));

    const messages = mock.getMessagesForChat(TEST_CHAT_ID);
    // Should have ONE message (only text, reasoning blocked)
    expect(messages.length).toBe(1);
    // Default caveman is "off" → suffix is "🗣️"
    expect(messages[0].text).toBe("Here is the answer: 4225 🗣️");
    // Should NOT have thinking prefix
    expect(messages[0].text).not.toContain("🧠");
  });
});
});
