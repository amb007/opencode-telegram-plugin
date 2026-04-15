import type { Api, RawApi } from "grammy";
import {
  getAllChatIds,
  getChatState,
} from "../state/store.js";
import { getActiveSessionId } from "../state/mode.js";
import { markdownToTelegramHtml, stripHtml } from "../utils/format.js";
import { chunkMessage } from "../utils/chunk.js";
import { safeSend } from "../utils/safeSend.js";
import { startTyping } from "../utils/typing.js";
import { logDebug } from "../utils/debug.js";
import type { CavemanLevel } from "../state/store.js";

// Emoji suffix per caveman level for final AI text responses
function getEmojiSuffix(caveman: CavemanLevel): string {
  const map: Record<CavemanLevel, string> = {
    off: " 🗣️",
    lite: " 🪶",
    full: " 🪨",
    ultra: " 🔥",
  };
  return map[caveman] ?? "";
}


// ---------------------------------------------------------------------------
// Event shapes (matching actual OpenCode SDK events)
// ---------------------------------------------------------------------------

export interface MessageUpdatedEvent {
  type: "message.updated";
  properties: {
    info: {
      id: string;
      sessionID: string;
      role: string;
      [key: string]: unknown;
    };
  };
}

export interface PartUpdatedEvent {
  type: "message.part.updated";
  properties: {
    part: {
      id: string;
      sessionID: string;
      messageID: string;
      type: string;
      text?: string;
      state?: string;
    };
  };
}

export interface PartDeltaEvent {
  type: "message.part.delta";
  properties: {
    sessionID: string;
    messageID: string;
    partID: string;
    field: string;
    delta: string;
  };
}

// ---------------------------------------------------------------------------
// Track assistant message IDs
// ---------------------------------------------------------------------------

const assistantMessageIds = new Set<string>();
const filteredMessageIds = new Set<string>();
export const blockedMessageIds = new Set<string>();
export const completedReasoningMessages = new Set<string>();
// Track OpenCode messageID -> Telegram messageId mapping
export const recentContentMap = new Map<string, string>(); // messageID -> Telegram messageId
// Track recent user messages to filter assistant echoes
export const recentUserMessages = new Set<string>();
// No TTL filtering - process all messages

export function handleMessageInfo(event: MessageUpdatedEvent): void {
  filteredMessageIds.clear();
  const { info } = event.properties;
  if (info.role === "assistant") {
    assistantMessageIds.add(info.id);
  }
  // User messages are tracked in handleTextMessage (messages.ts)
}

function isAssistantMessage(messageID: string): boolean {
  return assistantMessageIds.has(messageID);
}

// Track pending text messages that might be reasoning (not yet confirmed)
const pendingTextParts = new Map<string, { chatId: number; sctx: ChatStreamCtx }>();
// Track OpenCode messageID -> Telegram messageId mapping for deletion
const messageIdMap = new Map<string, number>();

function clearPendingText(partId: string): void {
  const pending = pendingTextParts.get(partId);
  if (pending) {
    logDebug(`Clearing pending text for part ${partId}`);
    pendingTextParts.delete(partId);
  }
}

// ---------------------------------------------------------------------------
// Per-part accumulated text (built from deltas)
// ---------------------------------------------------------------------------

const partTextAccumulator = new Map<string, string>();
const partTypeMap = new Map<string, string>(); // partID → "reasoning" | "text"

function appendDelta(partID: string, delta: string): string {
  const current = partTextAccumulator.get(partID) ?? "";
  const updated = current + delta;
  partTextAccumulator.set(partID, updated);
  return updated;
}

function clearAccumulated(partID: string): void {
  partTextAccumulator.delete(partID);
  partTypeMap.delete(partID);
}

function setPartType(partID: string, type: string): void {
  if (type === "reasoning" || type === "text") {
    partTypeMap.set(partID, type);
  }
}

function getPartType(partID: string): string | undefined {
  return partTypeMap.get(partID);
}

// ---------------------------------------------------------------------------
// Per-chat streaming context
// Simple model: store latest text, use setInterval to periodically edit.
// ---------------------------------------------------------------------------

interface ChatStreamCtx {
  latestRawText: string;
  latestHtml: string;
  isFinal: boolean;
  editTimer: ReturnType<typeof setInterval> | null;
  api: Api<RawApi>;
  editIntervalMs: number;
  editing: boolean;
  /** True while the initial sendMessage is in-flight */
  sending: boolean;
  /** The assistant message ID this stream belongs to */
  messageID: string;
  /** All part IDs seen so far in this stream — new parts get appended, not split */
  partIds: Set<string>;
  /** What type of part this is — "text" or "reasoning" */
  partType: "text" | "reasoning";
  /** Whether we've already sent a reasoning message (for this assistant message) */
  reasoningSent: boolean;
}

const chatStreamCtx = new Map<number, ChatStreamCtx>();

// Check if a given sctx is still the active context for a chat
function isActive(chatId: number, sctx: ChatStreamCtx): boolean {
  return chatStreamCtx.get(chatId) === sctx;
}

// ---------------------------------------------------------------------------
// Handle message.part.delta — incremental streaming text
// ONLY accumulates, NEVER sends. Sending happens in handlePartUpdated.
// ---------------------------------------------------------------------------

export function handlePartDelta(
  event: PartDeltaEvent,
  ctx: HookContext,
): void {
  const { sessionID, messageID, partID, field, delta } = event.properties;
  logDebug(`SDK IN: handlePartDelta msgID=${messageID} partID=${partID} field=${field} deltaLen=${delta.length} deltaPreview=${delta.substring(0, 40).replace(/\n/g, '\\n')}`);

  if (field !== "text") {
    logDebug(`SDK IN: handlePartDelta SKIPPED - field is not text`);
    return;
  }
  if (!isAssistantMessage(messageID)) {
    logDebug(`SDK IN: handlePartDelta SKIPPED - not assistant message, auto-registering`);
    assistantMessageIds.add(messageID);
    return; // User messages should not be processed here
  }

  const fullText = appendDelta(partID, delta);
  if (!fullText.trim()) {
    logDebug(`SDK IN: handlePartDelta SKIPPED - empty text after append`);
    return;
  }

  logDebug(`SDK IN: handlePartDelta fullTextLen=${fullText.length} fullTextPreview=${fullText.substring(0, 60).replace(/\n/g, '\\n')}`);

  // Update active stream if exists (for live display)
  // Only update if this partID belongs to the active stream
  let streamUpdated = false;
  for (const chatId of getAllChatIds()) {
    const sctx = chatStreamCtx.get(chatId);
    if (sctx && sctx.messageID === messageID && getActiveSessionId(chatId) === sessionID) {
      // Check if this partID is part of the current stream
      if (!sctx.partIds.has(partID)) {
        logDebug(`SDK IN: handlePartDelta partID=${partID} not in stream partIds, skipping update`);
        continue;
      }
      const html = markdownToTelegramHtml(fullText);
      sctx.latestRawText = fullText;
      sctx.latestHtml = html;
      streamUpdated = true;
      logDebug(`SDK IN: handlePartDelta updated stream for chat ${chatId}, sctx.latestRawText now ${sctx.latestRawText.length} chars`);
    }
  }

  if (!streamUpdated) {
    logDebug(`SDK IN: handlePartDelta no active stream for messageID=${messageID}, accumulating only`);
  }

  // ONLY accumulate - don't send. Sending happens in handlePartUpdated when type is known.
  logDebug(`SDK IN: handlePartDelta accumulated for part ${partID}, waiting for partUpdated to reveal type`);
}

// ---------------------------------------------------------------------------
// Handle message.part.updated — full part snapshot (may be final)
// This is where we create streams and send, because type is now known.
// ---------------------------------------------------------------------------

export interface HookContext {
  api: Api<RawApi>;
  editIntervalMs: number;
}

export function handlePartUpdated(
  event: PartUpdatedEvent,
  ctx: HookContext,
): void {
  const { part } = event.properties;
  logDebug(`handlePartUpdated ENTRY: msgID=${part.messageID} part.type=${part.type} part.state=${part.state} text first 80 chars: ${(part.text ?? "").substring(0, 80).replace(/\n/g, '\\n')}`);

  if (part.type !== "text" && part.type !== "reasoning") {
    logDebug(`handlePartUpdated: SKIPPING - not text or reasoning`);
    return;
  }
  if (!isAssistantMessage(part.messageID)) {
    logDebug(`handlePartUpdated: not assistant message, auto-registering`);
    assistantMessageIds.add(part.messageID);
    return; // User messages should not be processed here
  }

  const rawText = part.text ?? "";
  if (!rawText.trim()) {
    logDebug(`handlePartUpdated: SKIPPING - empty text`);
    return;
  }

  const { sessionID, id: partID } = part;
  const { api, editIntervalMs } = ctx;

  // Use text from accumulator (deltas) OR from partUpdated snapshot
  const accumulatedText = partTextAccumulator.get(partID) ?? "";
  const textToSend = accumulatedText || rawText;
  partTextAccumulator.set(partID, textToSend);
  setPartType(partID, part.type);

  const isFinal = part.state === "complete";
  const html = markdownToTelegramHtml(textToSend);

  logDebug(`handlePartUpdated: processing for ${getAllChatIds().length} chats, part.type=${part.type}, isFinal=${isFinal}, textToSend.length=${textToSend.length}`);
  for (const chatId of getAllChatIds()) {
    if (getActiveSessionId(chatId) !== sessionID) {
      logDebug(`handlePartUpdated: skipping chat ${chatId}, session mismatch`);
      continue;
    }
    logDebug(`handlePartUpdated: processing chat ${chatId}, accumulatedText.length=${accumulatedText.length}, rawText.length=${rawText.length}`);

    // For reasoning parts, check if showThinking is enabled
    if (part.type === "reasoning") {
      const chatState = getChatState(chatId);
      logDebug(`handlePartUpdated: reasoning part, showThinking=${chatState.showThinking}`);
      if (!chatState.showThinking) {
        logDebug(`handlePartUpdated: BLOCKING reasoning, adding ${part.messageID} to blockedMessageIds`);
        blockedMessageIds.add(part.messageID);
        return;
      }
    }

    // Note: When reasoning is blocked, we still want to show the text answer
    // The text part comes through with the same messageID but different part type
    // We only block reasoning parts, not the final answer

    // Now type is known - create/update stream and send
    const sctx = chatStreamCtx.get(chatId);
    logDebug(`handlePartUpdated: stream check - exists=${!!sctx}, messageID=${part.messageID}, existingMsgID=${sctx?.messageID}, type=${part.type}`);
    if (!sctx) {
      // First time - create stream and send initial message
      logDebug(`handlePartUpdated: CREATING NEW STREAM for ${part.messageID} type=${part.type}`);
      const newSctx: ChatStreamCtx = {
        latestRawText: textToSend,
        latestHtml: html,
        isFinal,
        editTimer: null,
        api,
        editIntervalMs,
        editing: false,
        sending: true,
        messageID: part.messageID,
        partIds: new Set([partID]),
        partType: part.type as "text" | "reasoning",
        reasoningSent: false,
      };
      chatStreamCtx.set(chatId, newSctx);
      logDebug(`handlePartUpdated: CALLING sendInitialMessage for ${part.messageID}`);
      void sendInitialMessage(chatId, newSctx);
  } else if (sctx.messageID === part.messageID) {
    if (part.type === "text" && sctx.partType === "reasoning") {
      // Text after reasoning - finalize reasoning and create NEW message for text
      logDebug(`handlePartUpdated: text after reasoning for same message ${part.messageID}, finalizing reasoning and creating new text message`);
      sctx.isFinal = true;
      // Stop timer and cleanup - reasoning message stays as-is
      cleanupStream(chatId);
      // Create NEW stream for text part
      const newSctx: ChatStreamCtx = {
        latestRawText: textToSend,
        latestHtml: html,
        isFinal,
        editTimer: null,
        api,
        editIntervalMs,
        editing: false,
        sending: true,
        messageID: part.messageID,
        partIds: new Set([partID]),
        partType: "text",
        reasoningSent: false,
      };
      chatStreamCtx.set(chatId, newSctx);
      void sendInitialMessage(chatId, newSctx);
    } else {
      // Same message, same or compatible type - update stream
      sctx.partIds.add(partID);
      sctx.latestRawText = textToSend;
      sctx.latestHtml = html;
      if (part.type === "reasoning") {
        sctx.partType = "reasoning";
      }
      if (isFinal) {
        sctx.isFinal = true;
        void doFinalEdit(chatId, sctx);
      }
    }
  } else {
    // Different messageID - finalize old and start new
    logDebug(`handlePartUpdated: new messageID=${part.messageID} old=${sctx.messageID} - finalizing old`);
    sctx.isFinal = true;
    // For reasoning, just cleanup (no final edit needed - message already complete)
    // For text, do final edit then cleanup
    if (sctx.partType === "text") {
      void doFinalEdit(chatId, sctx);
    }
    chatStreamCtx.delete(chatId);
    // Create new stream
      const newSctx: ChatStreamCtx = {
        latestRawText: textToSend,
        latestHtml: html,
        isFinal,
        editTimer: null,
        api,
        editIntervalMs,
        editing: false,
        sending: true,
        messageID: part.messageID,
        partIds: new Set([partID]),
        partType: part.type as "text" | "reasoning",
        reasoningSent: false,
      };
      chatStreamCtx.set(chatId, newSctx);
      void sendInitialMessage(chatId, newSctx);
    }
  }

  if (isFinal) {
    clearAccumulated(partID);
  }
}

// ---------------------------------------------------------------------------
// Send the initial message, then start the periodic edit timer
// ---------------------------------------------------------------------------

async function sendInitialMessage(chatId: number, sctx: ChatStreamCtx): Promise<void> {
  const chatState = getChatState(chatId);
  logDebug(`sendInitialMessage CALLED: partType=${sctx.partType} msgID=${sctx.messageID} htmlLen=${sctx.latestHtml.length}`);

  // Apply suffix for final text messages — so it's in the sent message AND in lastSentText
  // This prevents doEdit from adding it again (since latestRawText === lastSentText after send)
  if (sctx.isFinal && sctx.partType === "text") {
    const suffix = getEmojiSuffix(chatState.caveman);
    if (suffix) {
      const trimmed = sctx.latestRawText.trimEnd();
      if (!trimmed.endsWith(suffix)) {
        sctx.latestRawText = trimmed + suffix;
        sctx.latestHtml = markdownToTelegramHtml(sctx.latestRawText);
      }
    }
  }

  // Check for duplicate content (after suffix applied so hash includes suffix)
  const contentHash = sctx.latestRawText.trim().toLowerCase();
  const existingMsgId = recentContentMap.get(contentHash);
  if (existingMsgId) {
    logDebug(`sendInitialMessage: SKIPPING - content already sent as message ${existingMsgId}`);
    return;
  }

  if (!chatState.typingStop) {
    chatState.typingStop = startTyping(sctx.api, chatId);
  }

  // Prepend thinking indicator for reasoning parts (only if first reasoning)
  let htmlToSend = sctx.latestHtml;
  if (sctx.partType === "reasoning" && !sctx.reasoningSent) {
    htmlToSend = `🧠 <i>Thinking...</i>\n\n${sctx.latestHtml}`;
    sctx.reasoningSent = true;
    logDebug(`sendInitialMessage: FIRST reasoning, adding prefix`);
  }
  logDebug(`sendInitialMessage: partType=${sctx.partType}, reasoningSent=${sctx.reasoningSent}, htmlToSend first 100 chars: ${htmlToSend.substring(0, 100).replace(/\n/g, '\\n')}`);

  const chunks = chunkMessage(htmlToSend);
  if (chunks.length === 0) {
    sctx.sending = false;
    return;
  }

  // SDK OUT: Send to Telegram
  if (chunks.length === 0) {
    sctx.sending = false;
    return;
  }

  // SDK OUT: Send to Telegram
  let sentMsg: Awaited<ReturnType<typeof sctx.api.sendMessage>> | null = null;
  logDebug(`SDK OUT: sendMessage chatId=${chatId} partType=${sctx.partType} reasoningSent=${sctx.reasoningSent} htmlLen=${htmlToSend.length} htmlPreview=${htmlToSend.substring(0, 60).replace(/\n/g, '\\n')}`);
  try {
    sentMsg = await sctx.api.sendMessage(chatId, chunks[0], { parse_mode: "HTML" });
    logDebug(`SDK OUT SUCCESS: sendMessage sent message_id=${sentMsg?.message_id} textPreview=${(sentMsg?.text ?? "").substring(0, 60).replace(/\n/g, '\\n')}`);
    // Track content hash to prevent duplicates
    if (sentMsg?.message_id) {
      const contentHash = sctx.latestRawText.trim().toLowerCase();
      recentContentMap.set(contentHash, sentMsg.message_id.toString());
      logDebug(`Tracked content hash for message ${sentMsg.message_id}`);
    }
  } catch {
    // Fallback to plain text
    try {
      sentMsg = await sctx.api.sendMessage(chatId, stripHtml(htmlToSend));
      if (sentMsg?.message_id) {
        const contentHash = sctx.latestRawText.trim().toLowerCase();
        recentContentMap.set(contentHash, sentMsg.message_id.toString());
      }
    } catch {
      sctx.sending = false;
      cleanupStream(chatId);
      return;
    }
  }

  // After await: check if this context was cleaned up while we were sending
  if (!isActive(chatId, sctx)) {
    sctx.sending = false;
    return;
  }

  chatState.stream.messageId = sentMsg.message_id;
  chatState.stream.state = "SENT";
  chatState.stream.lastSentText = sctx.latestRawText;
  sctx.sending = false;

  // Track OpenCode messageID -> Telegram messageId for potential deletion
  messageIdMap.set(sctx.messageID, sentMsg.message_id);
  logDebug(`Tracked message ${sctx.messageID} -> Telegram ${sentMsg.message_id}`);

  // Send overflow chunks
  for (let i = 1; i < chunks.length; i++) {
    if (!isActive(chatId, sctx)) return;
    const r = await safeSend(() =>
      sctx.api.sendMessage(chatId, chunks[i], { parse_mode: "HTML" }),
    );
    if (r.ok && r.messageId !== undefined) {
      chatState.stream.chunks.push(r.messageId);
    }
  }

  // After sending overflow: recheck
  if (!isActive(chatId, sctx)) return;

  // If already final, just do final edit and cleanup (suffix was applied before chunking)
  if (sctx.isFinal) {
    if (sctx.latestRawText !== chatState.stream.lastSentText) {
      await doEdit(chatId, sctx);
    }
    cleanupStream(chatId);
    return;
  }

  // Start periodic edit timer (only if still active)
  if (!isActive(chatId, sctx)) return;
  sctx.editTimer = setInterval(() => {
    if (!isActive(chatId, sctx)) {
      clearInterval(sctx.editTimer!);
      sctx.editTimer = null;
      return;
    }
    void doEdit(chatId, sctx);
  }, sctx.editIntervalMs);
  if (typeof sctx.editTimer === "object" && "unref" in sctx.editTimer) {
    sctx.editTimer.unref();
  }
}

// ---------------------------------------------------------------------------
// Periodic edit — reads latest text and edits the Telegram message
// ---------------------------------------------------------------------------

async function doEdit(chatId: number, sctx: ChatStreamCtx): Promise<void> {
  if (sctx.editing || sctx.sending) return;
  if (!isActive(chatId, sctx)) return;
  sctx.editing = true;

  try {
    const chatState = getChatState(chatId);
    const msgId = chatState.stream.messageId;
    if (msgId === null) return;

    // Apply suffix for final text messages — but only if not already present
    // and only if content has changed (or this is the first edit for streaming)
    if (sctx.isFinal && sctx.partType === "text") {
      const suffix = getEmojiSuffix(chatState.caveman);
      if (suffix) {
        const trimmed = sctx.latestRawText.trimEnd();
        const alreadyHasSuffix = trimmed.endsWith(suffix);
        const contentChanged = sctx.latestRawText !== chatState.stream.lastSentText;
        // Only add suffix if: doesn't have it AND (content changed OR first edit for streaming)
        if (!alreadyHasSuffix && (contentChanged || !chatState.stream.lastSentText)) {
          sctx.latestRawText = trimmed + suffix;
          sctx.latestHtml = markdownToTelegramHtml(sctx.latestRawText);
        }
      }
    }

    if (sctx.latestRawText === chatState.stream.lastSentText) return;

    // Do NOT prepend thinking indicator in edits - message already has it from sendInitialMessage
    const editChunks = chunkMessage(sctx.latestHtml);
    if (editChunks.length === 0) return;

    const editResult = await safeSend(() =>
      sctx.api.editMessageText(chatId, msgId, editChunks[0], { parse_mode: "HTML" }),
    );

    if (!editResult.ok && editResult.reason === "parse error") {
      await safeSend(() =>
        sctx.api.editMessageText(chatId, msgId, stripHtml(editChunks[0])),
      );
    }

    chatState.stream.lastSentText = sctx.latestRawText;

    // Sync overflow chunks
    for (let i = 1; i < editChunks.length; i++) {
      const existingId = chatState.stream.chunks[i - 1];
      if (existingId !== undefined) {
        const r = await safeSend(() =>
          sctx.api.editMessageText(chatId, existingId, editChunks[i], { parse_mode: "HTML" }),
        );
        if (!r.ok && r.reason === "parse error") {
          await safeSend(() =>
            sctx.api.editMessageText(chatId, existingId, stripHtml(editChunks[i])),
          );
        }
      }
    }
  } finally {
    sctx.editing = false;
  }
}

// ---------------------------------------------------------------------------
// Final edit when stream completes — ensures final text is synced
// ---------------------------------------------------------------------------

async function doFinalEdit(chatId: number, sctx: ChatStreamCtx): Promise<void> {
  if (sctx.editing || sctx.sending) return;
  if (!isActive(chatId, sctx)) return;

  await doEdit(chatId, sctx);

  if (sctx.partType === "reasoning") {
    completedReasoningMessages.add(sctx.messageID);
    logDebug(`Marked message ${sctx.messageID} as completed reasoning`);
  }

  cleanupStream(chatId);
}

export function cleanupStream(chatId: number): void {
  const sctx = chatStreamCtx.get(chatId);
  if (!sctx) return;

  if (sctx.editTimer) {
    clearInterval(sctx.editTimer);
    sctx.editTimer = null;
  }

  const chatState = getChatState(chatId);
  if (chatState.typingStop) {
    chatState.typingStop();
    chatState.typingStop = null;
  }

  chatStreamCtx.delete(chatId);
  logDebug(`cleanupStream: chat ${chatId} stream cleaned up`);
}

/** Gracefully finalize stream - do final edit and cleanup */
export async function gracefulFinalizeStream(chatId: number): Promise<void> {
  const sctx = chatStreamCtx.get(chatId);
  if (!sctx) return;

  // Do final edit if content changed
  const chatState = getChatState(chatId);
  if (sctx.latestRawText !== chatState.stream.lastSentText) {
    await doFinalEdit(chatId, sctx);
  } else {
    cleanupStream(chatId);
  }
}
