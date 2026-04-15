import type { Context } from "grammy";
import type { OpencodeClient } from "@opencode-ai/sdk/v2/client";
import { resolveCallback, getChatState, getAllChatIds } from "../state/store.js";
import { attachSession, startIndependentSession } from "../state/mode.js";
import { safeSend } from "../utils/safeSend.js";
import { escapeHtml } from "../utils/format.js";
import { warnIfNoModel } from "./commands.js";
import { logDebug } from "../utils/debug.js";

// ---------------------------------------------------------------------------
// Client — v2 SDK (flat parameter style)
// ---------------------------------------------------------------------------

let _client: OpencodeClient | null = null;

export function setClient(client: OpencodeClient): void {
  _client = client;
}

function getClient(): OpencodeClient {
  if (!_client) throw new Error("OpenCode client not initialized");
  return _client;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Safely edits the text of the message that contained the tapped button.
 * Swallows errors (the message may already be edited or deleted).
 */
async function safeEditText(ctx: Context, text: string): Promise<void> {
  await safeSend(() =>
    ctx.editMessageText(text, { parse_mode: "HTML" }),
  );
}

/**
 * Returns the original text of the callback message, or an empty string.
 */
function originalMessageText(ctx: Context): string {
  return ctx.callbackQuery?.message?.text ?? "";
}

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

/**
 * Handles all inline-button callback queries.
 *
 * We always call `ctx.answerCallbackQuery()` — even on the error paths —
 * so Telegram dismisses the loading spinner on the client side.
 */
export async function handleCallback(ctx: Context): Promise<void> {
  const callbackData = ctx.callbackQuery?.data;
  logDebug(`Callback received: ${callbackData}`);

  // Malformed query — nothing we can do except dismiss the spinner
  if (!callbackData) {
    logDebug("Invalid callback: missing data");
    await safeSend(() =>
      ctx.answerCallbackQuery({ text: "Invalid callback." }),
    );
    return;
  }

  const chatId = ctx.chat?.id;
  if (!chatId) {
    logDebug("Invalid callback: unknown chat");
    await safeSend(() =>
      ctx.answerCallbackQuery({ text: "Unknown chat." }),
    );
    return;
  }

  // Resolve the opaque key back to its action + data payload
  const entry = resolveCallback(callbackData);
  if (!entry) {
    logDebug(`Callback not found: ${callbackData}`);
    await safeSend(() =>
      ctx.answerCallbackQuery({
        text: "⏰ This button has expired. Please repeat the command.",
        show_alert: true,
      }),
    );
    return;
  }

  logDebug(`Callback resolved: action=${entry.action}`);

  try {
    switch (entry.action) {
      // ----------------------------------------------------------------
      // Permission approval (once)
      // ----------------------------------------------------------------
      case "perm_approve": {
        const { sessionId, permissionId } = entry.data;
        logDebug(`perm_approve: session=${sessionId} perm=${permissionId}`);
        if (!sessionId || !permissionId) {
          logDebug("Invalid callback data: missing sessionId or permissionId");
          await safeSend(() =>
            ctx.answerCallbackQuery({ text: "Invalid callback data." }),
          );
          return;
        }

        await getClient().permission.respond({
          sessionID: sessionId,
          permissionID: permissionId,
          response: "once",
        });

for (const cid of getAllChatIds()) {
    getChatState(cid).pendingPermissions.delete(permissionId);
  }
  logDebug("Permission approved (once)");
        await safeSend(() => ctx.answerCallbackQuery({ text: "✅ Approved" }));
        await safeEditText(
          ctx,
          `${escapeHtml(originalMessageText(ctx))}\n\n✅ <b>Approved</b>`,
        );
        break;
      }

      // ----------------------------------------------------------------
      // Permission approval (always) — permanently whitelist
      // ----------------------------------------------------------------
      case "perm_always": {
        const { sessionId, permissionId } = entry.data;
        logDebug(`perm_always: session=${sessionId} perm=${permissionId}`);
        if (!sessionId || !permissionId) {
          logDebug("Invalid callback data: missing sessionId or permissionId");
          await safeSend(() =>
            ctx.answerCallbackQuery({ text: "Invalid callback data." }),
          );
          return;
        }

        await getClient().permission.respond({
          sessionID: sessionId,
          permissionID: permissionId,
          response: "always",
        });

for (const cid of getAllChatIds()) {
    getChatState(cid).pendingPermissions.delete(permissionId);
  }
  logDebug("Permission approved (always)");
        await safeSend(() => ctx.answerCallbackQuery({ text: "✅ Always Allowed" }));
        await safeEditText(
          ctx,
          `${escapeHtml(originalMessageText(ctx))}\n\n✅ <b>Always Allowed</b>`,
        );
        break;
      }

      // ----------------------------------------------------------------
      // Permission denial
      // ----------------------------------------------------------------
      case "perm_deny": {
        const { sessionId, permissionId } = entry.data;
        logDebug(`perm_deny: session=${sessionId} perm=${permissionId}`);
        if (!sessionId || !permissionId) {
          logDebug("Invalid callback data: missing sessionId or permissionId");
          await safeSend(() =>
            ctx.answerCallbackQuery({ text: "Invalid callback data." }),
          );
          return;
        }

        try {
          await getClient().permission.respond({
            sessionID: sessionId,
            permissionID: permissionId,
            response: "reject",
          });
        } catch (err) {
          logDebug(`perm_deny error: ${err}`);
          // SDK may not support explicit deny — fall through silently
        }

for (const cid of getAllChatIds()) {
    getChatState(cid).pendingPermissions.delete(permissionId);
  }
  logDebug("Permission denied");
        await safeSend(() => ctx.answerCallbackQuery({ text: "❌ Denied" }));
        await safeEditText(
          ctx,
          `${escapeHtml(originalMessageText(ctx))}\n\n❌ <b>Denied</b>`,
        );
        break;
      }

      // ----------------------------------------------------------------
      // Session attachment (from /attach or /switch picker)
      // ----------------------------------------------------------------
      case "attach_session": {
        const { sessionId } = entry.data;
        logDebug(`attach_session: ${sessionId}`);
        if (!sessionId) {
          logDebug("Invalid callback data: missing sessionId");
          await safeSend(() =>
            ctx.answerCallbackQuery({ text: "Invalid session ID." }),
          );
          return;
        }

        attachSession(chatId, sessionId);
        logDebug(`Session attached: ${sessionId}`);

        await safeSend(() =>
          ctx.answerCallbackQuery({ text: "✅ Attached!" }),
        );
        await safeEditText(
          ctx,
          `✅ Attached to session:\n<code>${escapeHtml(sessionId)}</code>`,
        );
        await warnIfNoModel(ctx, chatId);
        break;
      }

      // ----------------------------------------------------------------
      // /pending approval handlers — re-send buttons for each permission
      // ----------------------------------------------------------------
      case "pending_approve":
      case "pending_always":
      case "pending_deny": {
        const { sessionId, permissionId } = entry.data;
        logDebug(`${entry.action}: session=${sessionId} perm=${permissionId}`);
        if (!sessionId || !permissionId) {
          logDebug("Invalid callback data: missing sessionId or permissionId");
          await safeSend(() => ctx.answerCallbackQuery({ text: "Invalid data." }));
          return;
        }
        const response = entry.action === "pending_deny" ? "reject" : entry.action === "pending_always" ? "always" : "once";
        try {
          const result = await getClient().permission.respond({ sessionID: sessionId, permissionID: permissionId, response });
          // Check if SDK error (permission already resolved in TUI)
          const sdkErr = (result as any)?.error;
          if (sdkErr) {
            const errMsg = typeof sdkErr === "string" ? sdkErr : sdkErr?.message ?? sdkErr?.code ?? "";
            logDebug(`${entry.action} SDK error: ${errMsg}`);
            if (/already|resolved|not found|invalid/i.test(errMsg)) {
              // Permission was resolved in TUI — clean up local map
              logDebug(`Permission ${permissionId} already resolved in TUI, cleaning up`);
              for (const cid of getAllChatIds()) {
                getChatState(cid).pendingPermissions.delete(permissionId);
              }
              await safeSend(() => ctx.answerCallbackQuery({ text: "⏰ Already resolved in TUI" }));
              await safeEditText(ctx, `${escapeHtml(originalMessageText(ctx))}\n\n<i>Resolved in TUI</i>`);
              break;
            }
            throw new Error(errMsg);
          }
          // Delete from all chats' pendingPermissions
          for (const cid of getAllChatIds()) {
            getChatState(cid).pendingPermissions.delete(permissionId);
          }
          const label = response === "reject" ? "❌ Denied" : response === "always" ? "✅ Always Allowed" : "✅ Approved";
          logDebug(`Permission ${entry.action} success: ${label}`);
          await safeSend(() => ctx.answerCallbackQuery({ text: label }));
          await safeEditText(ctx, `${escapeHtml(originalMessageText(ctx))}\n\n<b>${label}</b>`);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          logDebug(`${entry.action} error: ${msg}`);
          await safeSend(() => ctx.answerCallbackQuery({ text: `❌ Failed: ${msg.slice(0, 190)}`, show_alert: true }));
        }
        break;
      }

      // ----------------------------------------------------------------
      // Model selection — reserved for future use
      // ----------------------------------------------------------------
      case "model_select": {
        const { modelId } = entry.data;
        await safeSend(() =>
          ctx.answerCallbackQuery({
            text: modelId ? `Selected: ${modelId}` : "Model selection coming soon.",
          }),
        );
        break;
      }

      // ----------------------------------------------------------------
      // Unknown action
      // ----------------------------------------------------------------
      default: {
        logDebug(`Unknown callback action: ${entry.action}`);
        await safeSend(() =>
          ctx.answerCallbackQuery({ text: "Unknown action." }),
        );
        break;
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // Best-effort: surface the error to the user via the callback answer
    await safeSend(() =>
      ctx.answerCallbackQuery({
        text: `❌ ${msg.slice(0, 190)}`,
        show_alert: true,
      }),
    );
  }
}
