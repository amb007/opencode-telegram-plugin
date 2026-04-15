import { describe, it, expect, beforeEach, vi } from "vitest";
import type { Api, RawApi } from "grammy";
import type { OpencodeClient } from "@opencode-ai/sdk/v2/client";
import {
  handlePartDelta,
  handlePartUpdated,
  handleMessageInfo,
  recentContentMap,
} from "../../src/hooks/message.js";
import { getChatState, cleanupChatStream } from "../../src/state/store.js";
import { attachSession } from "../../src/state/mode.js";
import { TelegramMock } from "../integration/telegram-mock.js";

describe("Message Handlers - Unit Tests", () => {
  const TEST_CHAT_ID = 123456789;
  const TEST_SESSION_ID = "test-session-unit";
  const TEST_MESSAGE_ID = "msg-test-unit";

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
    recentContentMap.clear(); // Clear content hash dedup
    const state = getChatState(TEST_CHAT_ID);
    state.showThinking = true;
    state.selectedModel = {
      providerID: "test",
      modelID: "test",
      displayName: "test/test",
    };
  });

  describe("handlePartDelta", () => {
    it("should only accumulate text, never send message", async () => {
      // Register assistant message first
      handleMessageInfo({
        type: "message.updated",
        properties: {
          info: { id: TEST_MESSAGE_ID, sessionID: TEST_SESSION_ID, role: "assistant" },
        },
      });

      // Delta arrives
      handlePartDelta(
        {
          type: "message.part.delta",
          properties: {
            sessionID: TEST_SESSION_ID,
            messageID: TEST_MESSAGE_ID,
            partID: "part-delta-001",
            field: "text",
            delta: "Hello world",
          },
        },
        createHookContext(),
      );

      // Give async operations time
      await new Promise((r) => setTimeout(r, 50));

      // No message should be sent yet
      const messages = mock.getMessagesForChat(TEST_CHAT_ID);
      expect(messages.length).toBe(0);
    });

    it("should accumulate multiple deltas", async () => {
      handleMessageInfo({
        type: "message.updated",
        properties: {
          info: { id: TEST_MESSAGE_ID, sessionID: TEST_SESSION_ID, role: "assistant" },
        },
      });

      // Multiple deltas
      handlePartDelta(
        {
          type: "message.part.delta",
          properties: {
            sessionID: TEST_SESSION_ID,
            messageID: TEST_MESSAGE_ID,
            partID: "part-delta-001",
            field: "text",
            delta: "Hello",
          },
        },
        createHookContext(),
      );

      handlePartDelta(
        {
          type: "message.part.delta",
          properties: {
            sessionID: TEST_SESSION_ID,
            messageID: TEST_MESSAGE_ID,
            partID: "part-delta-001",
            field: "text",
            delta: " world",
          },
        },
        createHookContext(),
      );

      await new Promise((r) => setTimeout(r, 50));

      // Still no message sent
      const messages = mock.getMessagesForChat(TEST_CHAT_ID);
      expect(messages.length).toBe(0);
    });
  });

  describe("handlePartUpdated", () => {
    it("should send message when type is text", async () => {
      handleMessageInfo({
        type: "message.updated",
        properties: {
          info: { id: TEST_MESSAGE_ID, sessionID: TEST_SESSION_ID, role: "assistant" },
        },
      });

      // Deltas accumulate first
      handlePartDelta(
        {
          type: "message.part.delta",
          properties: {
            sessionID: TEST_SESSION_ID,
            messageID: TEST_MESSAGE_ID,
            partID: "part-text-001",
            field: "text",
            delta: "Hello world",
          },
        },
        createHookContext(),
      );

      await new Promise((r) => setTimeout(r, 50));

      // No message yet
      let messages = mock.getMessagesForChat(TEST_CHAT_ID);
      expect(messages.length).toBe(0);

      // Updated reveals type
      handlePartUpdated(
        {
          type: "message.part.updated",
          properties: {
            part: {
              id: "part-text-001",
              sessionID: TEST_SESSION_ID,
              messageID: TEST_MESSAGE_ID,
              type: "text",
              text: "Hello world",
              state: "complete",
            },
          },
        },
        createHookContext(),
      );

      await new Promise((r) => setTimeout(r, 100));

      // Now message sent
      messages = mock.getMessagesForChat(TEST_CHAT_ID);
      expect(messages.length).toBe(1);
      expect(messages[0]?.text).toContain("Hello world");
    });

    it("should send message with 🧠 prefix when type is reasoning", async () => {
      handleMessageInfo({
        type: "message.updated",
        properties: {
          info: { id: TEST_MESSAGE_ID, sessionID: TEST_SESSION_ID, role: "assistant" },
        },
      });

      // Deltas accumulate
      handlePartDelta(
        {
          type: "message.part.delta",
          properties: {
            sessionID: TEST_SESSION_ID,
            messageID: TEST_MESSAGE_ID,
            partID: "part-reasoning-001",
            field: "text",
            delta: "Let me think about this...",
          },
        },
        createHookContext(),
      );

      await new Promise((r) => setTimeout(r, 50));

      // Updated reveals reasoning type
      handlePartUpdated(
        {
          type: "message.part.updated",
          properties: {
            part: {
              id: "part-reasoning-001",
              sessionID: TEST_SESSION_ID,
              messageID: TEST_MESSAGE_ID,
              type: "reasoning",
              text: "Let me think about this...",
              state: "complete",
            },
          },
        },
        createHookContext(),
      );

      await new Promise((r) => setTimeout(r, 100));

      const messages = mock.getMessagesForChat(TEST_CHAT_ID);
      expect(messages.length).toBe(1);
      expect(messages[0]?.text).toContain("🧠");
      expect(messages[0]?.text).toContain("Thinking...");
      expect(messages[0]?.text).toContain("Let me think about this...");
    });

    it("should block reasoning when showThinking is false", async () => {
      const chatState = getChatState(TEST_CHAT_ID);
      chatState.showThinking = false;

      handleMessageInfo({
        type: "message.updated",
        properties: {
          info: { id: TEST_MESSAGE_ID, sessionID: TEST_SESSION_ID, role: "assistant" },
        },
      });

      // Deltas accumulate
      handlePartDelta(
        {
          type: "message.part.delta",
          properties: {
            sessionID: TEST_SESSION_ID,
            messageID: TEST_MESSAGE_ID,
            partID: "part-reasoning-001",
            field: "text",
            delta: "Secret thinking...",
          },
        },
        createHookContext(),
      );

      await new Promise((r) => setTimeout(r, 50));

      // Updated reveals reasoning, should be blocked
      handlePartUpdated(
        {
          type: "message.part.updated",
          properties: {
            part: {
              id: "part-reasoning-001",
              sessionID: TEST_SESSION_ID,
              messageID: TEST_MESSAGE_ID,
              type: "reasoning",
              text: "Secret thinking...",
              state: "complete",
            },
          },
        },
        createHookContext(),
      );

      await new Promise((r) => setTimeout(r, 100));

      // No message should be sent
      const messages = mock.getMessagesForChat(TEST_CHAT_ID);
      expect(messages.length).toBe(0);
    });

    it("should allow text even when reasoning was blocked for same message", async () => {
      const chatState = getChatState(TEST_CHAT_ID);
      chatState.showThinking = false;

      handleMessageInfo({
        type: "message.updated",
        properties: {
          info: { id: TEST_MESSAGE_ID, sessionID: TEST_SESSION_ID, role: "assistant" },
        },
      });

      // Reasoning blocked first
      handlePartUpdated(
        {
          type: "message.part.updated",
          properties: {
            part: {
              id: "part-reasoning-001",
              sessionID: TEST_SESSION_ID,
              messageID: TEST_MESSAGE_ID,
              type: "reasoning",
              text: "Secret thinking",
              state: "complete",
            },
          },
        },
        createHookContext(),
      );

      await new Promise((r) => setTimeout(r, 50));

      // Text part for same message should also be blocked
      handlePartUpdated(
        {
          type: "message.part.updated",
          properties: {
            part: {
              id: "part-text-001",
              sessionID: TEST_SESSION_ID,
              messageID: TEST_MESSAGE_ID,
              type: "text",
              text: "The answer is 42",
              state: "complete",
            },
          },
        },
        createHookContext(),
      );

      await new Promise((r) => setTimeout(r, 50));

    // Text should be sent even though reasoning was blocked
    const messages = mock.getMessagesForChat(TEST_CHAT_ID);
    expect(messages.length).toBe(1);
    expect(messages[0].text).toBe("The answer is 42 🗣️");
  });

  it("should NOT delete reasoning message when new message arrives", async () => {
    // First reasoning message
    handleMessageInfo({
      type: "message.updated",
      properties: {
        info: { id: TEST_MESSAGE_ID, sessionID: TEST_SESSION_ID, role: "assistant" },
      },
    });

    handlePartDelta(
      {
        type: "message.part.delta",
        properties: {
          sessionID: TEST_SESSION_ID,
          messageID: TEST_MESSAGE_ID,
          partID: "part-reasoning-001",
          field: "text",
          delta: "Thinking about this...",
        },
      },
      createHookContext(),
    );

    await new Promise((r) => setTimeout(r, 50));

    // Reasoning sent
    handlePartUpdated(
      {
        type: "message.part.updated",
        properties: {
          part: {
            id: "part-reasoning-001",
            sessionID: TEST_SESSION_ID,
            messageID: TEST_MESSAGE_ID,
            type: "reasoning",
            text: "Thinking about this...",
            state: "complete",
          },
        },
      },
      createHookContext(),
    );

    await new Promise((r) => setTimeout(r, 100));

    // Reasoning message sent
    let messages = mock.getMessagesForChat(TEST_CHAT_ID);
    expect(messages.length).toBe(1);
    expect(messages[0]?.text).toContain("🧠");

    const reasoningMessageId = messages[0]?.messageId;

    // Now new message arrives
    const NEW_MESSAGE_ID = "msg-new-test";
    handleMessageInfo({
      type: "message.updated",
      properties: {
        info: { id: NEW_MESSAGE_ID, sessionID: TEST_SESSION_ID, role: "assistant" },
      },
    });

    handlePartDelta(
      {
        type: "message.part.delta",
        properties: {
          sessionID: TEST_SESSION_ID,
          messageID: NEW_MESSAGE_ID,
          partID: "part-text-002",
          field: "text",
          delta: "New answer",
        },
      },
      createHookContext(),
    );

    await new Promise((r) => setTimeout(r, 50));

    handlePartUpdated(
      {
        type: "message.part.updated",
        properties: {
          part: {
            id: "part-text-002",
            sessionID: TEST_SESSION_ID,
            messageID: NEW_MESSAGE_ID,
            type: "text",
            text: "New answer",
            state: "complete",
          },
        },
      },
      createHookContext(),
    );

    await new Promise((r) => setTimeout(r, 100));

    // Both messages should exist - reasoning NOT deleted
    messages = mock.getMessagesForChat(TEST_CHAT_ID);
    expect(messages.length).toBe(2);
    
    // First message still reasoning (not deleted)
    const deletedMessages = mock.getDeletedMessages();
    expect(deletedMessages.filter(m => m.messageId === reasoningMessageId).length).toBe(0);
  });

  it("should show thinking prefix for reasoning messages", async () => {
    const chatState = getChatState(TEST_CHAT_ID);
    chatState.showThinking = true;

    handleMessageInfo({
      type: "message.updated",
      properties: {
        info: { id: TEST_MESSAGE_ID, sessionID: TEST_SESSION_ID, role: "assistant" },
      },
    });

    // Reasoning part
    handlePartUpdated(
      {
        type: "message.part.updated",
        properties: {
          part: {
            id: "part-reasoning-001",
            sessionID: TEST_SESSION_ID,
            messageID: TEST_MESSAGE_ID,
            type: "reasoning",
            text: "Thinking about this",
            state: "complete",
          },
        },
      },
      createHookContext(),
    );

    await new Promise((r) => setTimeout(r, 50));

    const messages = mock.getMessagesForChat(TEST_CHAT_ID);
    expect(messages.length).toBe(1);
    // Should have thinking prefix
    expect(messages[0].text).toContain("🧠");
    expect(messages[0].text).toContain("Thinking...");
    expect(messages[0].text).toContain("Thinking about this");
  });

  it("should NOT block text when showThinking is false", async () => {
    const chatState = getChatState(TEST_CHAT_ID);
    chatState.showThinking = false;

    handleMessageInfo({
      type: "message.updated",
      properties: {
        info: { id: TEST_MESSAGE_ID, sessionID: TEST_SESSION_ID, role: "assistant" },
      },
    });

    // Text part should come through even with showThinking=false
    handlePartUpdated(
      {
        type: "message.part.updated",
        properties: {
          part: {
            id: "part-text-001",
            sessionID: TEST_SESSION_ID,
            messageID: TEST_MESSAGE_ID,
            type: "text",
            text: "Direct answer without reasoning",
            state: "complete",
          },
        },
      },
      createHookContext(),
    );

    await new Promise((r) => setTimeout(r, 50));

    const messages = mock.getMessagesForChat(TEST_CHAT_ID);
    expect(messages.length).toBe(1);
    expect(messages[0].text).toBe("Direct answer without reasoning 🗣️");
    // Should NOT have thinking prefix
    expect(messages[0].text).not.toContain("🧠");
  });

  it("should separate reasoning and text into two messages", async () => {
    const chatState = getChatState(TEST_CHAT_ID);
    chatState.showThinking = true;

    handleMessageInfo({
      type: "message.updated",
      properties: {
        info: { id: TEST_MESSAGE_ID, sessionID: TEST_SESSION_ID, role: "assistant" },
      },
    });

    // Reasoning part
    handlePartUpdated(
      {
        type: "message.part.updated",
        properties: {
          part: {
            id: "part-reasoning-001",
            sessionID: TEST_SESSION_ID,
            messageID: TEST_MESSAGE_ID,
            type: "reasoning",
            text: "Let me calculate this",
            state: "complete",
          },
        },
      },
      createHookContext(),
    );

    await new Promise((r) => setTimeout(r, 50));

    // Text part (same message ID, different type)
    handlePartUpdated(
      {
        type: "message.part.updated",
        properties: {
          part: {
            id: "part-text-001",
            sessionID: TEST_SESSION_ID,
            messageID: TEST_MESSAGE_ID,
            type: "text",
            text: "The answer is 4225",
            state: "complete",
          },
        },
      },
      createHookContext(),
    );

    await new Promise((r) => setTimeout(r, 50));

    // Should have TWO separate messages
    const messages = mock.getMessagesForChat(TEST_CHAT_ID);
    expect(messages.length).toBe(2);

    // First message is reasoning with prefix
    expect(messages[0].text).toContain("🧠");
    expect(messages[0].text).toContain("Let me calculate this");

    // Second message is text answer
    expect(messages[1].text).toBe("The answer is 4225 🗣️");
    expect(messages[1].text).not.toContain("🧠");
  });

  it("should update stream content via handlePartDelta for live streaming", async () => {
    const chatState = getChatState(TEST_CHAT_ID);
    chatState.showThinking = true;

    handleMessageInfo({
      type: "message.updated",
      properties: {
        info: { id: TEST_MESSAGE_ID, sessionID: TEST_SESSION_ID, role: "assistant" },
      },
    });

    // Start with partUpdated to create stream
    handlePartUpdated(
      {
        type: "message.part.updated",
        properties: {
          part: {
            id: "part-text-001",
            sessionID: TEST_SESSION_ID,
            messageID: TEST_MESSAGE_ID,
            type: "text",
            text: "Hello",
            state: undefined, // Not complete yet
          },
        },
      },
      createHookContext(),
    );

    await new Promise((r) => setTimeout(r, 50));

    // Now send delta to update the stream
    handlePartDelta(
      {
        type: "message.part.delta",
        properties: {
          sessionID: TEST_SESSION_ID,
          messageID: TEST_MESSAGE_ID,
          partID: "part-text-001",
          field: "text",
          delta: " world!",
        },
      },
      createHookContext(),
    );

    // Wait for timer to fire (editIntervalMs is typically 500ms)
    await new Promise((r) => setTimeout(r, 600));

    // Original message sent
    const messages = mock.getMessagesForChat(TEST_CHAT_ID);
    expect(messages.length).toBe(1);
    expect(messages[0].text).toContain("Hello");

    // Message should have been edited with updated content
    const edited = mock.getEditedMessages();
    expect(edited.length).toBeGreaterThan(0);
    expect(edited[edited.length - 1].text).toContain("Hello world!");
  });

  it("should process message when registered via message.updated first", async () => {
    // Use a unique message ID
    const uniqueMsgId = "msg-auto-register-test";

    // First register assistant message
    handleMessageInfo({
      type: "message.updated",
      properties: {
        info: { id: uniqueMsgId, sessionID: TEST_SESSION_ID, role: "assistant" },
      },
    });

    // Then partUpdated arrives
    handlePartUpdated(
      {
        type: "message.part.updated",
        properties: {
          part: {
            id: "part-reasoning-unique",
            sessionID: TEST_SESSION_ID,
            messageID: uniqueMsgId,
            type: "reasoning",
            text: "Registered reasoning",
            state: "complete",
          },
        },
      },
      createHookContext(),
    );

    await new Promise((r) => setTimeout(r, 100));

    // Message should have been sent
    const messages = mock.getMessagesForChat(TEST_CHAT_ID);
    expect(messages.length).toBe(1);
    expect(messages[0].text).toContain("Registered reasoning");
    expect(messages[0].text).toContain("🧠");
  });

  it("should NOT process user messages in handlePartDelta", async () => {
    // User message delta (not registered as assistant)
    handlePartDelta(
      {
        type: "message.part.delta",
        properties: {
          sessionID: TEST_SESSION_ID,
          messageID: TEST_MESSAGE_ID,
          partID: "part-text-001",
          field: "text",
          delta: "User message",
        },
      },
      createHookContext(),
    );

    await new Promise((r) => setTimeout(r, 50));

    // Should NOT create any stream or send message
    const messages = mock.getMessagesForChat(TEST_CHAT_ID);
    expect(messages.length).toBe(0);
  });

  it("should NOT create stream in handlePartDelta (only in handlePartUpdated)", async () => {
    const chatState = getChatState(TEST_CHAT_ID);
    chatState.showThinking = true;

    // Register assistant message
    handleMessageInfo({
      type: "message.updated",
      properties: {
        info: { id: TEST_MESSAGE_ID, sessionID: TEST_SESSION_ID, role: "assistant" },
      },
    });

    // Delta arrives first
    handlePartDelta(
      {
        type: "message.part.delta",
        properties: {
          sessionID: TEST_SESSION_ID,
          messageID: TEST_MESSAGE_ID,
          partID: "part-text-001",
          field: "text",
          delta: "Some content",
        },
      },
      createHookContext(),
    );

    await new Promise((r) => setTimeout(r, 50));

    // Stream should NOT be created yet (no message sent)
    let messages = mock.getMessagesForChat(TEST_CHAT_ID);
    expect(messages.length).toBe(0);

    // Now partUpdated arrives
    handlePartUpdated(
      {
        type: "message.part.updated",
        properties: {
          part: {
            id: "part-text-001",
            sessionID: TEST_SESSION_ID,
            messageID: TEST_MESSAGE_ID,
            type: "text",
            text: "Some content",
            state: "complete",
          },
        },
      },
      createHookContext(),
    );

    await new Promise((r) => setTimeout(r, 50));

    // NOW message should be sent
    messages = mock.getMessagesForChat(TEST_CHAT_ID);
    expect(messages.length).toBe(1);
    expect(messages[0].text).toContain("Some content");
  });

  it("should stop timer when text follows reasoning", async () => {
    const chatState = getChatState(TEST_CHAT_ID);
    chatState.showThinking = true;

    // Register assistant message
    handleMessageInfo({
      type: "message.updated",
      properties: {
        info: { id: TEST_MESSAGE_ID, sessionID: TEST_SESSION_ID, role: "assistant" },
      },
    });

    // Reasoning part arrives
    handlePartUpdated(
      {
        type: "message.part.updated",
        properties: {
          part: {
            id: "part-reasoning-001",
            sessionID: TEST_SESSION_ID,
            messageID: TEST_MESSAGE_ID,
            type: "reasoning",
            text: "Thinking about this",
            state: "complete",
          },
        },
      },
      createHookContext(),
    );

    await new Promise((r) => setTimeout(r, 50));

    // Should have reasoning message
    let messages = mock.getMessagesForChat(TEST_CHAT_ID);
    expect(messages.length).toBe(1);
    expect(messages[0].text).toContain("🧠");

    // Text part arrives for same message
    handlePartUpdated(
      {
        type: "message.part.updated",
        properties: {
          part: {
            id: "part-text-001",
            sessionID: TEST_SESSION_ID,
            messageID: TEST_MESSAGE_ID,
            type: "text",
            text: "Here is the answer",
            state: "complete",
          },
        },
      },
      createHookContext(),
    );

    await new Promise((r) => setTimeout(r, 50));

    // Should have TWO separate messages
    messages = mock.getMessagesForChat(TEST_CHAT_ID);
    expect(messages.length).toBe(2);
    expect(messages[0].text).toContain("Thinking about this");
    expect(messages[0].text).toContain("🧠");
    expect(messages[1].text).toBe("Here is the answer 🗣️");

    // Wait to ensure timer doesn't edit reasoning message
    await new Promise((r) => setTimeout(r, 600));

    // Edits should not corrupt messages
    const edited = mock.getEditedMessages();
    // Reasoning should NOT be edited after text arrives
    const reasoningEdited = edited.filter(m => m.text?.includes("Thinking about this"));
    expect(reasoningEdited.length).toBe(0);
  });

  it("should stop timer when new message arrives", async () => {
    const chatState = getChatState(TEST_CHAT_ID);
    chatState.showThinking = true;

    // First assistant message
    handleMessageInfo({
      type: "message.updated",
      properties: {
        info: { id: "msg-first", sessionID: TEST_SESSION_ID, role: "assistant" },
      },
    });

    // First reasoning part
    handlePartUpdated(
      {
        type: "message.part.updated",
        properties: {
          part: {
            id: "part-reasoning-001",
            sessionID: TEST_SESSION_ID,
            messageID: "msg-first",
            type: "reasoning",
            text: "First thought",
            state: "complete",
          },
        },
      },
      createHookContext(),
    );

    await new Promise((r) => setTimeout(r, 50));

    // Should have first message
    let messages = mock.getMessagesForChat(TEST_CHAT_ID);
    expect(messages.length).toBe(1);
    expect(messages[0].text).toContain("First thought");

    // Second assistant message
    handleMessageInfo({
      type: "message.updated",
      properties: {
        info: { id: "msg-second", sessionID: TEST_SESSION_ID, role: "assistant" },
      },
    });

    // Second text part
    handlePartUpdated(
      {
        type: "message.part.updated",
        properties: {
          part: {
            id: "part-text-002",
            sessionID: TEST_SESSION_ID,
            messageID: "msg-second",
            type: "text",
            text: "Second answer",
            state: "complete",
          },
        },
      },
      createHookContext(),
    );

    await new Promise((r) => setTimeout(r, 50));

    // Should have TWO separate messages
    messages = mock.getMessagesForChat(TEST_CHAT_ID);
    expect(messages.length).toBe(2);
    expect(messages[0].text).toContain("First thought");
    expect(messages[1].text).toContain("Second answer");

    // Wait to ensure timer doesn't edit first message
    await new Promise((r) => setTimeout(r, 600));

    // First message should NOT be edited
    const edited = mock.getEditedMessages();
    const firstMessageEdited = edited.filter(m => m.text?.includes("First thought"));
    expect(firstMessageEdited.length).toBe(0);
  });

  it("should NOT update stream for different partID", async () => {
    const chatState = getChatState(TEST_CHAT_ID);
    chatState.showThinking = true;

    // Register assistant message
    handleMessageInfo({
      type: "message.updated",
      properties: {
        info: { id: TEST_MESSAGE_ID, sessionID: TEST_SESSION_ID, role: "assistant" },
      },
    });

    // First part (text) creates stream
    handlePartUpdated(
      {
        type: "message.part.updated",
        properties: {
          part: {
            id: "part-text-001",
            sessionID: TEST_SESSION_ID,
            messageID: TEST_MESSAGE_ID,
            type: "text",
            text: "First part",
            state: "complete",
          },
        },
      },
      createHookContext(),
    );

    await new Promise((r) => setTimeout(r, 50));

// Should have first message
  let messages = mock.getMessagesForChat(TEST_CHAT_ID);
  expect(messages.length).toBe(1);
  expect(messages[0].text).toBe("First part 🗣️");

  // Delta for DIFFERENT partID (not part of the stream)
    handlePartDelta(
      {
        type: "message.part.delta",
        properties: {
          sessionID: TEST_SESSION_ID,
          messageID: TEST_MESSAGE_ID,
          partID: "part-different-002", // Different partID, not in stream
          field: "text",
          delta: " should not appear",
        },
      },
      createHookContext(),
    );

// Wait for potential timer
  await new Promise((r) => setTimeout(r, 600));

  // Message should NOT be updated with delta content
  messages = mock.getMessagesForChat(TEST_CHAT_ID);
  expect(messages.length).toBe(1);
  expect(messages[0].text).toBe("First part 🗣️");
  expect(messages[0].text).not.toContain("should not appear");

    // No edits should have been made
    const edited = mock.getEditedMessages();
    expect(edited.length).toBe(0);
  });

  it("should filter out old messages on re-attach", async () => {
    const chatState = getChatState(TEST_CHAT_ID);
    chatState.showThinking = true;

    // Register first assistant message (old)
    handleMessageInfo({
      type: "message.updated",
      properties: {
        info: { id: "msg-old", sessionID: TEST_SESSION_ID, role: "assistant" },
      },
    });

    // Process old message
    handlePartUpdated(
      {
        type: "message.part.updated",
        properties: {
          part: {
            id: "part-old",
            sessionID: TEST_SESSION_ID,
            messageID: "msg-old",
            type: "text",
            text: "Old message",
            state: "complete",
          },
        },
      },
      createHookContext(),
    );

    await new Promise((r) => setTimeout(r, 50));

// Old message should be sent (first time)
  let messages = mock.getMessagesForChat(TEST_CHAT_ID);
  expect(messages.length).toBe(1);
  expect(messages[0].text).toBe("Old message 🗣️");

  // Simulate re-attach: same old message comes again
    handlePartUpdated(
      {
        type: "message.part.updated",
        properties: {
          part: {
            id: "part-old",
            sessionID: TEST_SESSION_ID,
            messageID: "msg-old",
            type: "text",
            text: "Old message",
            state: "complete",
          },
        },
      },
      createHookContext(),
    );

    await new Promise((r) => setTimeout(r, 50));

    // Should NOT create duplicate
    messages = mock.getMessagesForChat(TEST_CHAT_ID);
    expect(messages.length).toBe(1);
  });
});
});
