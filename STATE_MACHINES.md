# State Machines in OpenCode Telegram Plugin

## Overview

This document identifies all state machines in the plugin and their interactions.

---

## 1. ChatStreamCtx (Per-Chat Streaming State)

**Purpose**: Tracks a single streaming message being built from deltas

### States

```
┌─────────────┐     ┌─────────────┐     ┌─────────────┐
│   SENDING   │────▶│    SENT     │────▶│    EDITING  │
│ (sendMessage │     │ (messageId  │     │ (timer fires│
│  in-flight)  │     │  assigned)  │     │  edits)     │
└─────────────┘     └─────────────┘     └──────┬──────┘
                                                │
                                                ▼
                                       ┌─────────────┐
                                       │    FINAL    │
                                       │  (isFinal   │
                                       │   = true)   │
                                       └─────────────┘
```

**Note**: `handlePartDelta` accumulates text only (never sends). `handlePartUpdated` creates the stream and starts a periodic edit timer. Messages stream live to Telegram via throttled `editMessageText` calls (default 2500ms interval).

### Key Fields

| Field | Type | Purpose |
|-------|------|---------|
| `partType` | `"text" \| "reasoning"` | Type of current part |
| `sending` | `boolean` | Initial sendMessage in-flight? |
| `editing` | `boolean` | editMessageText in-progress? |
| `isFinal` | `boolean` | Stream complete? |
| `reasoningSent` | `boolean` | Has 🧠 prefix been added? |
| `messageID` | `string` | OpenCode message ID |
| `partIds` | `Set<string>` | All part IDs in this stream |
| `editTimer` | `Interval \| null` | Periodic edit timer |

### Transitions

1. **partUpdated arrives, no stream** → Create ChatStreamCtx (sending=true), call `sendInitialMessage`
2. **Delta arrives** → Accumulate into `partTextAccumulator`, update `latestRawText`/`latestHtml` if stream exists for this messageID
3. **Send completes** → sending=false, chatState.stream updated, overflow chunks sent, timer started
4. **Timer fires** → `doEdit()` sends throttled in-place updates
5. **isFinal=true** → `doFinalEdit()` then `cleanupStream()` (stops timer, removes context)
6. **Reasoning → Text transition** (same messageID) → Finalize reasoning, create NEW stream for text, send NEW Telegram message

---

## 2. Part Type Discovery

**Problem**: SDK sends `part.type` in `partUpdated`, but deltas arrive first

### State Machine

```
                    ┌──────────────────┐
                    │  TYPE_UNKNOWN    │
                    │ (accumulating    │
                    │  deltas only)    │
                    └────────┬─────────┘
                             │
                        partUpdated arrives
                             │
                             ▼
                    ┌──────────────────┐
         ┌──────────│   TYPE_KNOWN     │
         │          │ (text/reasoning) │
         │          └────────┬─────────┘
         │                   │
         │                   │ same messageID, new type
         │                   │ (reasoning → text)
         │                   ▼
         │          Finalize old stream, create NEW stream
         │
         │          ┌──────────────────┐
         └─────────▶│  NEW_MSG         │
                     │ (different       │
                     │  messageID)      │
                     └──────────────────┘
```

**Flow**:
1. **TYPE_UNKNOWN** → `handlePartDelta` accumulates into `partTextAccumulator`, type not yet known
2. **TYPE_KNOWN** → `handlePartUpdated` reveals type via `part.type`, creates stream
3. **NEW_MSG** → New part with same `messageID` but different `partType` (reasoning→text) — finalize old, create new
4. **Diff msgID** → New part with different `messageID` (finalize old, create new)

### Fixed

✅ **Bug Fixed**: Previously when `showThinking=false`, deltas could be sent before type was known. Now `handlePartDelta` only accumulates (never sends), and sending only happens in `handlePartUpdated` when type is known.

---

## 3. Stream Tracker (ChatState.stream)

**Purpose**: Track Telegram message state

### States

```
IDLE ──▶ PENDING_SEND ──▶ SENT ──▶ EDITING ──▶ FINAL
```

### Fields

- `messageId`: Telegram message ID
- `lastSentText`: Last text sent to Telegram (for dedup)
- `chunks`: Array of overflow message IDs (4096+ char splits)
- `state`: Current state

---

## 4. Reasoning Message Tracking

**Purpose**: Track completed reasoning messages for cleanup

### State

```typescript
completedReasoningMessages: Set<string>  // OpenCode message IDs
```

Added in `doFinalEdit()` when `partType === "reasoning"`. Used to mark reasoning as complete.

---

## 5. Blocked Message Tracking

**Purpose**: Block reasoning parts when `/thinking off`

### State

```typescript
blockedMessageIds: Set<string>  // OpenCode message IDs
```

When `showThinking=false` and reasoning part arrives:
1. Add messageID to `blockedMessageIds`
2. Reasoning part is dropped — no message sent

**Note**: Text parts for the same messageID are NOT blocked. When the text answer arrives, a separate Telegram message is sent with the final answer.

✅ **Fixed**: Previously deltas could be sent before blocking. Now sending only happens after type is known, so blocking works correctly.

---

## 6. Content Deduplication

**Purpose**: Prevent duplicate messages with identical content

### State

```typescript
recentContentMap: Map<string, string>  // contentHash -> Telegram messageId
```

Before sending, `sendInitialMessage` checks if `contentHash` (trimmed lowercase text) already exists in the map. If so, skips the send.

---

## 7. Chat State

### Fields

| Field | States | Purpose |
|-------|--------|---------|
| `mode` | detached/attached/independent | Session attachment |
| `showThinking` | true/false | Display reasoning? |
| `started` | true/false | Has /start run? |
| `caveman` | off/lite/full/ultra | Response style |
| `stream` | `{ messageId, lastSentText, chunks, state }` | Current stream tracker |
| `typingStop` | `() => void \| null` | Typing indicator stopper |

---

## Interaction Diagram

```
User Message
    │
    ▼
┌───────────────┐
│ handlePartDelta│──▶ Accumulates content ONLY
│ (deltas)       │    Type UNKNOWN, NEVER sends
└───────┬───────┘
        │
        ▼
┌───────────────┐
│handlePartUpdated│──▶ Type revealed, DECIDES to send
│               │    Creates ChatStreamCtx if needed
└───────┬───────┘
        │
        ▼
┌────────────┐
│showThinking │
│   check     │
└──────┬─────┘
       │
   ┌───┴───┐
   │       │
 true     false
   │       │
   ▼       ▼
Send 🧠    Block reasoning,
message    text answer still
           goes through (separate msg)
```

---

## Previously Identified Problems (All Resolved)

### Problem 1: Timing Race ✅ FIXED
**Issue**: Deltas sent before type known
**Result**: Content visible before filtering applied
**Solution**: Defer sending until `partUpdated` reveals type

### Problem 2: Duplicate Messages ✅ FIXED
**Issue**: `finalizeThenStartNew` + new messageID = multiple messages
**Result**: User sees duplicates
**Solution**: Content hash dedup via `recentContentMap`, proper reasoning→text message separation

### Problem 3: Wrong Content ✅ FIXED
**Issue**: Text message gets reasoning content
**Result**: "🧠 Thinking..." contains wrong text
**Solution**: `partTypeMap` tracks per-part type, text accumulates separately from reasoning

### Problem 4: Reasoning Messages Deleted ✅ FIXED
**Issue**: Text part overwrote `partType`, reasoning messages deleted
**Result**: Reasoning messages disappeared when text arrived
**Solution**: `partTypeMap` preserves type per partID, separate Telegram messages for reasoning and text
