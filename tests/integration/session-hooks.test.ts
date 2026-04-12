import { describe, it, expect, beforeEach } from "vitest";
import type { Api, RawApi } from "grammy";
import { TelegramMock, createMockSessionEvent } from "./telegram-mock.js";
import {
  handleSessionIdle,
  handleSessionCreated,
  handleSessionError,
  clearIdleTimestamps,
} from "../../src/hooks/session.js";
import { cleanupChatStream } from "../../src/state/store.js";
import { attachSession, detachSession } from "../../src/state/mode.js";

describe("Session Lifecycle Hooks", () => {
  const TEST_CHAT_ID = 123456789;
  const TEST_SESSION_ID = "test-session-123";
  let mock: TelegramMock;
  let mockApi: ReturnType<TelegramMock["createMockApi"]>;

  function createHookContext(): { api: Api<RawApi>; editIntervalMs: number } {
    return {
      api: mockApi as unknown as Api<RawApi>,
      editIntervalMs: 2500,
    };
  }

  beforeEach(() => {
    mock = new TelegramMock();
    mockApi = mock.createMockApi();
    cleanupChatStream(TEST_CHAT_ID);
    detachSession(TEST_CHAT_ID);
    clearIdleTimestamps();
  });

  describe("handleSessionIdle", () => {
    it("should send idle message when session becomes idle", async () => {
      attachSession(TEST_CHAT_ID, TEST_SESSION_ID);

      const event = createMockSessionEvent("session.idle", TEST_SESSION_ID);
      handleSessionIdle(
        event as Parameters<typeof handleSessionIdle>[0],
        createHookContext(),
      );

      await new Promise((r) => setTimeout(r, 50));

      const messages = mock.getMessagesForChat(TEST_CHAT_ID);
      expect(messages).toHaveLength(1);
      expect(messages[0]?.text).toContain("idle");
      expect(messages[0]?.text).toContain("⏸");
    });

    it("should NOT send duplicate idle messages within 5 seconds", async () => {
      attachSession(TEST_CHAT_ID, TEST_SESSION_ID);

      const event = createMockSessionEvent("session.idle", TEST_SESSION_ID);
      const ctx = createHookContext();

      handleSessionIdle(
        event as Parameters<typeof handleSessionIdle>[0],
        ctx,
      );
      await new Promise((r) => setTimeout(r, 50));

      handleSessionIdle(
        event as Parameters<typeof handleSessionIdle>[0],
        ctx,
      );
      await new Promise((r) => setTimeout(r, 50));

      const messages = mock.getMessagesForChat(TEST_CHAT_ID);
      expect(messages).toHaveLength(1);
    });

    it("should allow idle messages after 5 second cooldown", async () => {
      attachSession(TEST_CHAT_ID, TEST_SESSION_ID);

      const event = createMockSessionEvent("session.idle", TEST_SESSION_ID);
      handleSessionIdle(
        event as Parameters<typeof handleSessionIdle>[0],
        createHookContext(),
      );
      await new Promise((r) => setTimeout(r, 50));

      const messagesAfterFirst = mock.getMessagesForChat(TEST_CHAT_ID);
      expect(messagesAfterFirst).toHaveLength(1);
    });

    it("should only notify attached chats for the session", async () => {
      const OTHER_CHAT_ID = 987654321;
      attachSession(TEST_CHAT_ID, TEST_SESSION_ID);

      const event = createMockSessionEvent("session.idle", TEST_SESSION_ID);
      handleSessionIdle(
        event as Parameters<typeof handleSessionIdle>[0],
        createHookContext(),
      );

      await new Promise((r) => setTimeout(r, 50));

      const messages = mock.getMessagesForChat(TEST_CHAT_ID);
      const otherMessages = mock.getMessagesForChat(OTHER_CHAT_ID);

      expect(messages).toHaveLength(1);
      expect(otherMessages).toHaveLength(0);
    });
  });

  describe("handleSessionCreated", () => {
    it("should notify when new session is created", async () => {
      attachSession(TEST_CHAT_ID, TEST_SESSION_ID);

      const event = createMockSessionEvent("session.created", TEST_SESSION_ID, {
        title: "Test Session",
      });
      handleSessionCreated(
        event as Parameters<typeof handleSessionCreated>[0],
        createHookContext(),
      );

      await new Promise((r) => setTimeout(r, 50));

      const messages = mock.getMessagesForChat(TEST_CHAT_ID);
      expect(messages).toHaveLength(1);
      expect(messages[0]?.text).toContain("Test Session");
      expect(messages[0]?.text).toContain("🚀");
    });

    it("should show session ID if no title provided", async () => {
      attachSession(TEST_CHAT_ID, TEST_SESSION_ID);

      const event = createMockSessionEvent("session.created", TEST_SESSION_ID);
      handleSessionCreated(
        event as Parameters<typeof handleSessionCreated>[0],
        createHookContext(),
      );

      await new Promise((r) => setTimeout(r, 50));

      const messages = mock.getMessagesForChat(TEST_CHAT_ID);
      expect(messages).toHaveLength(1);
      expect(messages[0]?.text).toContain(TEST_SESSION_ID);
    });
  });

  describe("handleSessionError", () => {
    it("should notify chat of session errors", async () => {
      attachSession(TEST_CHAT_ID, TEST_SESSION_ID);

      const event = createMockSessionEvent("session.error", TEST_SESSION_ID, {
        error: "Something went wrong",
      });
      handleSessionError(
        event as Parameters<typeof handleSessionError>[0],
        createHookContext(),
      );

      await new Promise((r) => setTimeout(r, 50));

      const messages = mock.getMessagesForChat(TEST_CHAT_ID);
      expect(messages).toHaveLength(1);
      expect(messages[0]?.text).toContain("Something went wrong");
      expect(messages[0]?.text).toContain("⚠️");
    });
  });
});
