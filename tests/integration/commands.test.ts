import { describe, it, expect, beforeEach } from "vitest";
import { getChatState } from "../../src/state/store.js";
import { thinkingCommand, cavemanCommand } from "../../src/handlers/commands.js";

describe("Commands", () => {
  const TEST_CHAT_ID = 123456789;
  let mockCtx: any;
  let replies: string[];

  beforeEach(() => {
    replies = [];
    mockCtx = {
      chat: { id: TEST_CHAT_ID },
      match: "",
      reply: async (text: string) => {
        replies.push(text);
        return { message_id: 1 };
      },
    };
  });

  describe("/thinking command", () => {
    it("should toggle showThinking when /thinking", async () => {
      const chatState = getChatState(TEST_CHAT_ID);
      chatState.showThinking = true;

      await thinkingCommand(mockCtx);

      expect(chatState.showThinking).toBe(false);
      expect(replies.length).toBeGreaterThan(0);
      expect(replies[0]).toContain("🚫");
    });

    it("should set showThinking=true with /thinking on", async () => {
      const chatState = getChatState(TEST_CHAT_ID);
      chatState.showThinking = false;
      mockCtx.match = "on";

      await thinkingCommand(mockCtx);

      expect(chatState.showThinking).toBe(true);
      expect(replies[0]).toContain("🧠");
    });

    it("should set showThinking=false with /thinking off", async () => {
      const chatState = getChatState(TEST_CHAT_ID);
      chatState.showThinking = true;
      mockCtx.match = "off";

      await thinkingCommand(mockCtx);

      expect(chatState.showThinking).toBe(false);
      expect(replies[0]).toContain("🚫");
    });
  });

  describe("/caveman command", () => {
    it("should cycle caveman level when /caveman", async () => {
      const chatState = getChatState(TEST_CHAT_ID);
      chatState.caveman = "off";

      await cavemanCommand(mockCtx);

      // Cycle: off -> full -> lite -> ultra -> off
      expect(chatState.caveman).toBe("full");
    });

    it("should set caveman level with /caveman full", async () => {
      const chatState = getChatState(TEST_CHAT_ID);
      mockCtx.match = "full";

      await cavemanCommand(mockCtx);

      expect(chatState.caveman).toBe("full");
    });

it("should set caveman off with /caveman off", async () => {
     const chatState = getChatState(TEST_CHAT_ID);
     chatState.caveman = "full";
     mockCtx.match = "off";

     await cavemanCommand(mockCtx);

     expect(chatState.caveman).toBe("off");
     expect(replies).toContain("Talk normally again.");
   });

   it("should send 'Talk normally again.' when switching to off", async () => {
     const chatState = getChatState(TEST_CHAT_ID);
     chatState.caveman = "lite";
     mockCtx.match = "off";
     replies = [];

     await cavemanCommand(mockCtx);

     expect(chatState.caveman).toBe("off");
     expect(replies.length).toBe(1);
     expect(replies[0]).toBe("Talk normally again.");
   });
  });
});
