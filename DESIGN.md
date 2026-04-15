# Clean Design: Delta vs Updated Separation

## Problem
Both `handlePartDelta` and `handlePartUpdated` called `updateChatStream`, causing:
- Duplicate sends
- Race conditions
- Unclear ownership

## Solution

### `handlePartDelta` - Accumulate ONLY
- Append delta to `partTextAccumulator`
- If stream exists: update `latestRawText`/`latestHtml` for live display
- If no stream: do nothing (wait for partUpdated)
- NEVER create stream, NEVER send

### `handlePartUpdated` - Decide & Start Streaming
- Use `part.type` (now known from SDK) to decide:
  - If reasoning + showThinking=false: BLOCK (drop entirely)
  - Otherwise: START STREAM
- Accumulator already has text from prior `part.delta` events
- Create stream if doesn't exist
- Handle type transitions (new part with different type, same messageID)
- Send initial message (first chunk)
- Start periodic edit timer for live updates

### `doEdit` - Stream Updates
- Called periodically by timer (every ~2500ms default)
- Edits existing Telegram message via `editMessageText`
- Updates as new content arrives
- Continues until stream is finalized

### `doFinalEdit` - Completion
- Called when `part.state === "complete"` or during cleanup
- Does one last edit to sync final text
- For reasoning: marks message as completed in `completedReasoningMessages`
- Calls `cleanupStream()` to stop timer and clear context

### Reasoning → Text Transition
When text arrives after reasoning (same messageID):
1. Reasoning message stays as-is (not deleted)
2. Stream is finalized and cleaned up
3. NEW stream created for text part
4. NEW Telegram message sent for the text answer

## Benefits
1. Type always known when starting stream
2. No duplicate messages
3. Live streaming to Telegram (message builds up)
4. Clear ownership: Delta=accumulate, Updated=start, Timer=update
5. Reasoning and text appear as separate messages in Telegram

## Current Implementation (message.ts)

1. `handlePartDelta()` — accumulates into `partTextAccumulator`, updates existing stream only
2. `handlePartUpdated()` — checks `showThinking`, creates stream, sends, starts timer
3. `sendInitialMessage()` — sends first chunk, optionally prepends `🧠 Thinking...` for reasoning
4. Timer (default `editIntervalMs`) calls `doEdit()` periodically
5. `cleanupStream()` stops timer, stops typing indicator, removes context
6. `gracefulFinalizeStream()` does final edit before cleanup
7. Content hash dedup via `recentContentMap` prevents duplicate sends
