import { describe, it, expect, beforeEach, vi } from "vitest";
import { getChatState, cleanupChatStream } from "../../src/state/store.js";
import { restartCommand } from "../../src/handlers/commands.js";
import { setClient } from "../../src/handlers/commands.js";

// Mock child_process and fs
vi.mock("child_process", () => ({
  exec: vi.fn(),
}));

vi.mock("node:fs", () => ({
  readFileSync: vi.fn(),
}));

import { exec } from "child_process";
import { readFileSync } from "node:fs";

describe("restartCommand", () => {
  const TEST_CHAT_ID = 123456789;

  let mockCtx: any;
  let replies: string[];

  beforeEach(() => {
    vi.clearAllMocks();
    replies = [];
    cleanupChatStream(TEST_CHAT_ID);
    const state = getChatState(TEST_CHAT_ID);
    state.selectedModel = null;

    mockCtx = {
      chat: { id: TEST_CHAT_ID },
      reply: async (text: string) => {
        replies.push(text);
        return { message_id: 1 };
      },
    };
    // Default: PID file not found
    (readFileSync as any).mockImplementation((path: string) => {
      if (path === "/tmp/opencode-wrapper.pid") {
        throw new Error("not found");
      }
      return "12345";
    });
  });

  it("should send restart message", async () => {
    (readFileSync as any).mockReturnValueOnce("12345");
    (exec as any).mockImplementation((cmd: string, cb: (err: any, stdout: string) => void) => {
      // Simulate successful kill
      if (cmd.includes("kill -15 12345")) {
        cb(null, "");
      } else {
        cb(null, "");
      }
    });

    await restartCommand(mockCtx);

    expect(replies.length).toBeGreaterThan(0);
    expect(replies[0]).toContain("🔄 Restarting OpenCode");
    expect(replies[0]).toContain("Status reset");
  });

  it("should kill exact PID from PID file when available", async () => {
    (readFileSync as any).mockReturnValueOnce("99999");
    (exec as any).mockImplementation((cmd: string, cb: (err: any, stdout: string) => void) => {
      if (cmd.includes("kill -15 99999")) {
        cb(null, "");
      } else {
        cb(null, "");
      }
    });

    await restartCommand(mockCtx);

    expect((exec as any)).toHaveBeenCalledWith("kill -15 99999", expect.any(Function));
  });

  it("should fallback to awk search when PID file missing", async () => {
    (readFileSync as any).mockImplementation((path: string) => {
      throw new Error("not found");
    });
    (exec as any).mockImplementation((cmd: string, cb: (err: any, stdout: string) => void) => {
      if (cmd.includes("ps -eo pid,command | awk")) {
        cb(null, "12345"); // simulate awk finding PID
      } else if (cmd.includes("kill -15 12345")) {
        cb(null, "");
      } else {
        cb(null, "");
      }
    });

    await restartCommand(mockCtx);

    expect((exec as any)).toHaveBeenCalledWith("ps -eo pid,command | awk '$2 == \"opencode\" && $3 == \"--continue\" {print $1}'", expect.any(Function));
    expect((exec as any)).toHaveBeenCalledWith("kill -15 12345", expect.any(Function));
  });

  it("should not call fallback awk if PID file kill succeeds", async () => {
    (readFileSync as any).mockReturnValueOnce("99999");
    (exec as any).mockImplementation((cmd: string, cb: (err: any, stdout: string) => void) => {
      if (cmd.includes("kill -15 99999")) {
        cb(null, "");
      } else {
        cb(null, "");
      }
    });

    await restartCommand(mockCtx);

    // Should not have called the awk search
    expect(exec as any).not.toHaveBeenCalledWith(expect.stringContaining("awk"), expect.any(Function));
  });
});
