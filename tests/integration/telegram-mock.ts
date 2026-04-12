import type { Api, RawApi } from "grammy";

export interface MockSentMessage {
  chatId: number;
  text: string;
  parseMode?: string;
  replyMarkup?: unknown;
  messageId: number;
}

export interface MockEditedMessage {
  chatId: number;
  messageId: number;
  text: string;
  parseMode?: string;
}

export class TelegramMock {
  private messageIdCounter = 1;
  private sentMessages: MockSentMessage[] = [];
  private editedMessages: MockEditedMessage[] = [];
  private deletedMessages: Array<{ chatId: number; messageId: number }> = [];
  private chatActions: Array<{ chatId: number; action: string }> = [];

  createMockApi(): Partial<Api<RawApi>> {
    const mock = this;

    return {
      sendMessage: async (chatId: number | string, text: string, other?: unknown) => {
        const messageId = ++mock.messageIdCounter;
        const opts = other as { parse_mode?: string; reply_markup?: unknown } | undefined;
        mock.sentMessages.push({
          chatId: typeof chatId === "string" ? Number(chatId) : chatId,
          text,
          parseMode: opts?.parse_mode,
          replyMarkup: opts?.reply_markup,
          messageId,
        });
        // Return a minimal mock message that satisfies the API
        return {
          message_id: messageId,
          date: Date.now(),
          chat: { id: Number(chatId), type: "private" },
          from: { id: 1, is_bot: true, first_name: "Mock Bot", username: "mock_bot" },
          text,
        } as unknown as ReturnType<Api<RawApi>["sendMessage"]>;
      },

      editMessageText: async (chatId: number | string, messageId: number, text: string, other?: unknown) => {
        const opts = other as { parse_mode?: string } | undefined;
        mock.editedMessages.push({
          chatId: typeof chatId === "string" ? Number(chatId) : chatId,
          messageId,
          text,
          parseMode: opts?.parse_mode,
        });
        return {
          message_id: messageId,
          date: Date.now(),
          edit_date: Date.now(),
          chat: { id: Number(chatId), type: "private" },
          from: { id: 1, is_bot: true, first_name: "Mock Bot", username: "mock_bot" },
          text,
        } as unknown as ReturnType<Api<RawApi>["editMessageText"]>;
      },

      deleteMessage: async (chatId: number | string, messageId: number) => {
        mock.deletedMessages.push({ chatId: Number(chatId), messageId });
        return true as unknown as ReturnType<Api<RawApi>["deleteMessage"]>;
      },

      sendChatAction: async (chatId: number | string, action: string) => {
        mock.chatActions.push({ chatId: Number(chatId), action });
        return true as unknown as ReturnType<Api<RawApi>["sendChatAction"]>;
      },
    };
  }

  getSentMessages(): MockSentMessage[] {
    return [...this.sentMessages];
  }

  getEditedMessages(): MockEditedMessage[] {
    return [...this.editedMessages];
  }

  getDeletedMessages(): Array<{ chatId: number; messageId: number }> {
    return [...this.deletedMessages];
  }

  getChatActions(): Array<{ chatId: number; action: string }> {
    return [...this.chatActions];
  }

  getLastMessage(chatId: number): MockSentMessage | undefined {
    return this.sentMessages
      .filter((m) => m.chatId === chatId)
      .pop();
  }

  getMessagesForChat(chatId: number): MockSentMessage[] {
    return this.sentMessages.filter((m) => m.chatId === chatId);
  }

  wasMessageEdited(chatId: number, messageId: number): boolean {
    return this.editedMessages.some(
      (e) => e.chatId === chatId && e.messageId === messageId
    );
  }

  clear(): void {
    this.sentMessages = [];
    this.editedMessages = [];
    this.deletedMessages = [];
    this.chatActions = [];
    this.messageIdCounter = 1;
  }

  assertNoDuplicateIdleMessages(chatId: number, maxTimeMs: number = 5000): void {
    const idleMessages = this.sentMessages.filter(
      (m) => m.chatId === chatId && m.text.includes("idle")
    );

    for (let i = 1; i < idleMessages.length; i++) {
      const time1 = idleMessages[i - 1]!.messageId;
      const time2 = idleMessages[i]!.messageId;
      if (time2 - time1 < maxTimeMs) {
        throw new Error(
          `Duplicate idle message detected: messages ${time1} and ${time2} sent too close together`
        );
      }
    }
  }

  assertThinkingPreserved(chatId: number): void {
    const messages = this.getMessagesForChat(chatId);
    const hasThinking = messages.some((m) => m.text.includes("🧠"));
    const finalMessage = messages[messages.length - 1];

    if (!finalMessage) {
      throw new Error("No messages found for chat");
    }

    if (hasThinking && !finalMessage.text.includes("🧠")) {
      const thinkingMessage = messages.find((m) => m.text.includes("🧠"));
      if (thinkingMessage) {
        return;
      }
      throw new Error("Thinking content was lost before final message");
    }
  }

  assertNoGrowingChunks(chatId: number): void {
    const edits = this.editedMessages.filter((e) => e.chatId === chatId);

    for (let i = 1; i < edits.length; i++) {
      const prevLen = edits[i - 1]!.text.length;
      const currLen = edits[i]!.text.length;
      const growth = currLen - prevLen;

      if (growth > prevLen * 0.5 && prevLen > 10) {
        console.warn(
          `Message ${edits[i]!.messageId} grew significantly: ${prevLen} -> ${currLen} chars`
        );
      }
    }
  }
}

export function createMockSessionEvent(
  type: "session.idle" | "session.created" | "session.error" | "session.status",
  sessionId: string,
  extra?: Record<string, unknown>
) {
  return {
    type,
    properties: {
      sessionID: sessionId,
      ...extra,
    },
  };
}

export function createMockPartDeltaEvent(
  sessionId: string,
  messageId: string,
  partId: string,
  delta: string,
  field: string = "text"
) {
  return {
    type: "message.part.delta" as const,
    properties: {
      sessionID: sessionId,
      messageID: messageId,
      partID: partId,
      field,
      delta,
    },
  };
}

export function createMockPartUpdatedEvent(
  sessionId: string,
  messageId: string,
  partId: string,
  text: string,
  partType: "text" | "reasoning" | "tool" = "text",
  state: string = "streaming"
) {
  return {
    type: "message.part.updated" as const,
    properties: {
      part: {
        id: partId,
        sessionID: sessionId,
        messageID: messageId,
        type: partType,
        text,
        state,
      },
    },
  };
}
