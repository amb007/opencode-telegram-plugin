import { describe, it, expect, beforeEach, vi } from "vitest";
import { pendingCommand } from "../../src/handlers/commands.js";
import { getChatState, getAllChatIds } from "../../src/state/store.js";
import type { Context } from "grammy";
import type { InlineKeyboard } from "grammy";

const TEST_CHAT_ID = 123456789;

describe("/pending Command", () => {
  let replies: Array<{ text: string; options?: any }>;
  let mockCtx: Context;

  beforeEach(() => {
    replies = [];
    mockCtx = {
      chat: { id: TEST_CHAT_ID },
      reply: vi.fn(async (text: string, options?: any) => {
        replies.push({ text, options });
        return { message_id: replies.length };
      }),
    } as unknown as Context;

    // Clear pending permissions
    const state = getChatState(TEST_CHAT_ID);
    state.pendingPermissions.clear();
  });

  it("should show empty state when no pending permissions", async () => {
    await pendingCommand(mockCtx);

    expect(replies).toHaveLength(1);
    expect(replies[0].text).toBe("No pending permission requests.");
  });

  it("should show active permission with approve/deny buttons", async () => {
    const state = getChatState(TEST_CHAT_ID);
    const now = Date.now();
    state.pendingPermissions.set("per_123", {
      permissionId: "per_123",
      sessionId: "ses_456",
      tool: "bash",
      description: "ls -la",
      telegramMessageId: null,
      timestamp: now - 30000,
    });

    await pendingCommand(mockCtx);

    // Should have header + 1 permission message
    expect(replies.length).toBeGreaterThanOrEqual(2);
    expect(replies[0].text).toContain("Pending Permission");
    expect(replies[1].text).toContain("bash");
    expect(replies[1].text).toContain("ls -la");
    expect(replies[1].options?.reply_markup).toBeDefined();
  });

  it("should show multiple permissions as separate messages", async () => {
    const state = getChatState(TEST_CHAT_ID);
    const now = Date.now();
    state.pendingPermissions.set("per_1", {
      permissionId: "per_1",
      sessionId: "ses_456",
      tool: "bash",
      description: "command 1",
      telegramMessageId: null,
      timestamp: now - 30000,
    });
    state.pendingPermissions.set("per_2", {
      permissionId: "per_2",
      sessionId: "ses_456",
      tool: "read",
      description: "command 2",
      telegramMessageId: null,
      timestamp: now - 60000,
    });

    await pendingCommand(mockCtx);

    // Should have header + 2 permission messages
    expect(replies.length).toBeGreaterThanOrEqual(3);
    expect(replies[1].text).toContain("bash");
    expect(replies[2].text).toContain("read");
  });

  it("should show expired permissions with EXPIRED label", async () => {
    const state = getChatState(TEST_CHAT_ID);
    const now = Date.now();
    state.pendingPermissions.set("per_old", {
      permissionId: "per_old",
      sessionId: "ses_456",
      tool: "bash",
      description: "old command",
      telegramMessageId: null,
      timestamp: now - 900000, // 15 min ago (expired)
    });

    await pendingCommand(mockCtx);

    expect(replies.length).toBeGreaterThanOrEqual(2);
    expect(replies[1].text).toContain("⚠️ EXPIRED");
    expect(replies[1].options?.reply_markup).toBeDefined();
  });
});
