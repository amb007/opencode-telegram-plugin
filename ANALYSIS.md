# Repository Analysis: opencode-telegram-plugin

## Overview

**Package**: `@tormentalabs/opencode-telegram-plugin` v0.4.0
**Purpose**: Telegram bot plugin for [OpenCode](https://opencode.ai) — remote control and independent sessions from your phone
**License**: GPL-3.0-or-later
**Author**: marco-jardim
**Runtime**: Node.js / Bun (ESM)
**Repository**: https://github.com/marco-jardim/opencode-telegram-plugin

---

## What It Does

This plugin embeds a Telegram bot inside OpenCode (an AI coding assistant). It lets you:

- **Remotely control** your OpenCode TUI session from Telegram — send prompts, stream responses in real-time
- **Create independent sessions** for async work from your phone
- **Approve/deny tool permissions** via inline buttons (Approve / Always / Deny)
- **Run shell commands** directly from Telegram (`!git status` or `/shell`)
- **Monitor tool execution** status in real-time
- **Manage sessions** — switch, list, create, undo/redo, compact, share

---

## Dependencies

| Package | Version | Purpose |
|---------|---------|---------|
| `grammy` | ^1.35.0 | Telegram Bot framework |
| `@grammyjs/auto-retry` | ^2.0.0 | Automatic retry on 429/500 errors |
| `@opencode-ai/plugin` | >=1.0.0 (peer) | OpenCode plugin interface |
| `@opencode-ai/sdk` | >=1.0.0 (peer) | OpenCode SDK v2 client |

---

## Architecture

### TUI vs Telegram Sessions

**Important distinction**: TUI (Terminal UI) and Telegram operate as **separate clients** talking to the same OpenCode server:

- **TUI**: Direct OpenCode interface, messages bypass this plugin entirely
- **Telegram**: Goes through this plugin's `handleTextMessage` handler

**Key implications:**
1. Plugin can **only see Telegram messages**, not TUI activity
2. Sessions are **independently attached** — TUI and Telegram can be attached to different sessions
3. After `/restart`, **only Telegram state resets** (in-memory), TUI continues normally
4. `/restart` kills OpenCode → both TUI and plugin restart, but TUI's session attachment is typically restored by the wrapper

**Code paths:**
- Telegram messages → `src/handlers/messages.ts` → `handleTextMessage()`
- TUI messages → Direct to OpenCode server (plugin not involved)

### Plugin Data Flow

```
Telegram message → handleTextMessage()
→ Check !shell prefix
→ Check YES/NO/ALWAYS permission reply
→ Resolve active session (auto-attach fallback)
→ session.prompt() via SDK (fire-and-forget)
→ Response streams back via event hooks
```

### Original Architecture Diagram

```
┌─────────────────────────────────────────────────────────┐
│                    OpenCode Server                       │
│  (in-process Hono app, no TCP port)                      │
├─────────────────────────────────────────────────────────┤
│                    Plugin Entry (index.ts)               │
│  - Creates v2 SDK client with in-process fetch           │
│  - Resolves config (file + env)                          │
│  - Creates & starts bot                                  │
│  - Registers event dispatcher (12+ event types)          │
│  - Registers /telegram command handler                   │
│  - Graceful shutdown (SIGINT)                            │
├──────────┬──────────────┬───────────────┬────────────────┤
│  Config  │    Bot       │   Handlers    │    Hooks       │
│ config.ts│   bot.ts     │               │                │
│          │              │ commands.ts   │ message.ts     │
│ - File   │ - grammY     │ 20+ commands  │ session.ts     │
│   I/O    │   bot        │ messages.ts   │ permission.ts  │
│ - Env    │ - Middleware │ callbacks.ts  │ tool.ts        │
│   vars   │ - Commands   │               │                │
│ - Atomic │ - Callbacks  │               │                │
│   write  │ - Menu reg   │               │                │
├──────────┴──────────────┴───────────────┴────────────────┤
│                    State Layer                            │
│  store.ts  → Per-chat state, stream tracker, callbacks   │
│  mode.ts   → Session mode (attached/independent/detached)│
│  mapping.ts→ Persistent chat↔session mapping (JSON file) │
├─────────────────────────────────────────────────────────┤
│                    Utilities                              │
│  format.ts   → Markdown→HTML, HTML escaping              │
│  chunk.ts    → Entity-aware 4096-char message splitting  │
│  throttle.ts → Trailing-edge throttle                    │
│  safeSend.ts → Error-classified API wrapper              │
│  typing.ts   → Typing indicator manager                  │
└─────────────────────────────────────────────────────────┘
```

---

## Data Flow

### 1. Plugin Initialization (`index.ts`)

1. Creates OpenCode v2 SDK client using the host's in-process `fetch` (no network)
2. Resolves config: `~/.config/opencode/telegram.json` + env vars (env wins)
3. Initializes persistent chat mapping store
4. Creates grammY bot with auto-retry, middleware, and all commands
5. Starts long-polling (drops pending updates)
6. Returns hooks object for OpenCode event system

### 2. User → OpenCode Path

```
Telegram message → handleTextMessage()
  → Check !shell prefix
  → Check YES/NO/ALWAYS permission reply
  → Resolve active session (auto-attach fallback)
  → session.prompt() via SDK (fire-and-forget)
  → Response streams back via event hooks
```

### 3. OpenCode → Telegram Path

```
OpenCode event → event dispatcher (index.ts)
  → message.part.delta    → handlePartDelta()    → accumulate only, NEVER send
  → message.part.updated  → handlePartUpdated()  → create stream, send, start edit timer
  → permission.asked      → send inline keyboard [Approve|Always|Deny]
  → permission.updated    → (same, dual event shape support)
  → tool.execute.before   → typing indicator
  → tool.execute.after    → typing indicator
  → message.part.updated (type=tool) → rich tool status display
  → session.created/idle/error/status → lifecycle notifications
  → file.edited           → (no-op, covered by tool hooks)
```

---

## State Management

### Three Session Modes (per chat)

| Mode | Behavior |
|------|----------|
| **`attached`** | Mirrors an active TUI session. User sees what TUI sees. |
| **`independent`** | Standalone session created via `/new`. Runs separately. |
| **`detached`** | No active session. Messages ignored until `/attach` or `/new`. |

### Stream State Machine

```
IDLE → PENDING_SEND → SENT → EDITING → FINAL
```

### Callback System

Inline buttons use opaque 6-character keys mapped to `{action, data, expiresAt}` with 10-minute TTL. Expired callbacks are cleaned every 2 minutes via `setInterval`.

### Persistent Mapping

Chat↔session mappings saved to `.opencode/telegram/chat-mappings.json` with atomic writes (write to temp + rename) and debounced saves (500ms).

---

## Key Design Decisions

### 1. In-Process Communication

The v2 SDK client reuses OpenCode's internal `fetch` (extracted from the v1 client's config). This avoids any network overhead — all API calls are routed through Hono's in-process handler. The `baseUrl` is a placeholder.

```typescript
const v1Config = (client as any)?._client?.getConfig?.() ?? {};
const inProcessFetch = typeof v1Config.fetch === "function" ? v1Config.fetch : undefined;
const v2 = createOpencodeClient({
  baseUrl,
  directory,
  ...(inProcessFetch ? { fetch: inProcessFetch } : {}),
});
```

### 2. Fire-and-Forget Prompts

`session.prompt()` is called without awaiting — responses arrive via event hooks (`message.part.delta`, etc.), not the call's return value. This matches OpenCode's streaming architecture.

### 3. Throttled Streaming

Message edits are rate-limited (default 2500ms) to avoid Telegram API rate limits. The streamer uses `setInterval` with `isActive()` guards for race safety.

### 4. Entity-Aware Chunking

Messages exceeding Telegram's 4096-char limit are split at newline/space boundaries with HTML tag preservation. Open tags are closed at the boundary and reopened in the next chunk, preserving attributes like `href` on `<a>` tags.

### 5. Dual Permission Event Handling

Supports both `permission.asked` (legacy) and `permission.updated` (SDK standard) event shapes, normalizing to a common display format. Metadata is introspected to build readable descriptions.

### 6. Error Resilience

`safeSend()` classifies Telegram errors into retryable (rate limit, parse error) vs non-retryable (bot blocked, message deleted). "Message not modified" is treated as success (silent no-op).

---

## Command Reference (20+ Telegram Commands)

### Session Management
| Command | Description |
|---------|-------------|
| `/start` | Initialize bot, auto-attach to active session |
| `/attach [id]` | Attach to a session (shows picker if no ID) |
| `/detach` | Detach from the current session |
| `/new [title]` | Create an independent session |
| `/sessions` | List all sessions |
| `/switch [id]` | Switch to a different session |

### Interaction
| Command | Description |
|---------|-------------|
| *(text message)* | Send as prompt to OpenCode |
| `!command` | Run a shell command (e.g. `!git status`) |
| `/shell <cmd>` | Run a shell command |

### Model & Config
| Command | Description |
|---------|-------------|
| `/model` | List available models with favorites |
| `/model <provider/model-id>` | Set a specific model for this chat |
| `/model reset` | Reset to the default model |
| `/effort [low\|medium\|high]` | Set/show reasoning effort level |

### Information
| Command | Description |
|---------|-------------|
| `/status` | Show current connection status |
| `/help` | Show help |
| `/diff` | Show changed files in current session |
| `/messages [n]` | Show last N messages (default: 5, max: 20) |
| `/pending` | List pending permission requests |
| `/commands` | List all available OpenCode commands |

### Session Control
| Command | Description |
|---------|-------------|
| `/abort` | Abort the current operation |
| `/oc_undo` | Undo last message and file changes |
| `/oc_redo` | Redo undone changes |
| `/oc_compact` | Summarize/compact the session |
| `/oc_share` | Share the session (get URL) |

### Configuration
| Command | Description |
|---------|-------------|
| `/telegram set-token <TOKEN>` | Save bot token |
| `/telegram remove-token` | Remove saved bot token |
| `/telegram set-users <id1,id2>` | Restrict to specific users |
| `/telegram remove-users` | Allow all users |
| `/telegram set-interval <ms>` | Set edit throttle interval |
| `/telegram auto-attach <on\|off>` | Toggle auto-attach |
| `/telegram status` | Show resolved config |
| `/telegram show` | Show raw config file contents |
| `/telegram path` | Show config file location |
| `/telegram help` | Show help |

Dynamic `/oc_*` catch-all routes any custom OpenCode command through `session.command()`.

---

## File-by-File Breakdown

| File | Lines | Responsibility |
|------|-------|----------------|
| `src/index.ts` | 428 | Plugin entry, lifecycle, event dispatcher, `/telegram` command |
| `src/config.ts` | 218 | Config file I/O, env var layering, atomic writes |
| `src/bot.ts` | 234 | grammY bot creation, middleware, command registration, menu |
| `src/handlers/commands.ts` | 1058 | All 20+ Telegram command implementations |
| `src/handlers/messages.ts` | 252 | Text message → prompt relay, permission text replies |
| `src/handlers/callbacks.ts` | 229 | Inline button callback resolution |
| `src/hooks/message.ts` | 528 | Streaming: delta accumulation, throttled edits, chunking |
| `src/hooks/session.ts` | 126 | Session lifecycle: created, idle, error, status |
| `src/hooks/permission.ts` | 223 | Permission prompts → inline keyboards |
| `src/hooks/tool.ts` | 413 | Tool execution status: running/completed/error with rich display |
| `src/state/store.ts` | 167 | Per-chat state, stream tracker, callback registry |
| `src/state/mode.ts` | 40 | Session mode manager (attached/independent/detached) |
| `src/state/mapping.ts` | 112 | Persistent chat↔session mapping with atomic JSON writes |
| `src/utils/format.ts` | 120 | Markdown→Telegram HTML conversion, HTML escaping |
| `src/utils/chunk.ts` | 186 | Entity-aware message splitting at 4096 chars |
| `src/utils/throttle.ts` | 128 | Trailing-edge throttle with flush/cancel |
| `src/utils/safeSend.ts` | 99 | Error-classified Telegram API wrapper |
| `src/utils/typing.ts` | 30 | Typing indicator manager |

**Total**: ~5,323 lines of TypeScript across 17 source files.

---

## Notable Technical Patterns

1. **Module-level client injection**: Handlers use `setClient()` pattern rather than passing client through every call — decouples bot creation from SDK dependency
2. **Race condition guards**: `isActive()` checks after every `await` to prevent stale context operations
3. **Synchronous state marking**: Tool status uses synchronous `sentToolMessages.set()` before async send to prevent duplicate messages from rapid events
4. **Graceful stream finalization**: `gracefulFinalizeStream()` waits for in-flight edits before cleanup, ensuring no text is lost
5. **Atomic file writes**: Both config and mapping use write-to-temp + `renameSync` for crash-safe persistence

---

## Configuration Resolution

Configuration is resolved by layering **env vars** over **config file** over **defaults**:

| Setting | Env Var | Config Key | Default |
|---------|---------|------------|---------|
| Bot token | `TELEGRAM_BOT_TOKEN` | `botToken` | — |
| Allowed users | `TELEGRAM_ALLOWED_USERS` | `allowedUsers` | `""` (all) |
| Edit interval | `TELEGRAM_EDIT_INTERVAL_MS` | `editIntervalMs` | `2500` |
| Auto-attach | `TELEGRAM_AUTO_ATTACH` | `autoAttach` | `true` |
| Debug logging | `TELEGRAM_PLUGIN_DEBUG` | — | `false` |

---

## Debug Logging

Set `TELEGRAM_PLUGIN_DEBUG=true` to enable debug logging. All debug output goes to `/tmp/telegram-plugin-debug.log` (not console).

**Files that use debug logging**:
- `src/utils/debug.ts` — unified debug logging utility
- `src/utils/format.ts` — thinking tag stripping debug
- `src/hooks/message.ts` — streaming flow debug
- `src/hooks/permission.ts` — permission handling debug

---

## Thinking Content

### What Is Thinking?

AI models like Claude, OpenAI, Kimi, and others use "thinking" or "reasoning" content — internal reasoning displayed before generating final answers. Different models use different formats:

| Model | Format | Example |
|-------|--------|---------|
| Claude, OpenAI | XML tags | `<think>` ... `</think>` |
| Kimi | Backticks | ```` thinking ... ``` ```` |
| Kimi | Indented | ` thinking ...` (indented) |
| Caveman mode | Plain text | ` thinking ` (no tags) |

### How the Plugin Handles Thinking

**TUI (OpenCode Interface)**:
- ALWAYS shows full conversation including thinking (grayed out)
- Thinking is part of OpenCode's native display
- Not affected by Telegram `/thinking` setting

**Telegram**:
- `/thinking on`: Shows thinking content with `🧠 Thinking...` prefix, then actual reasoning text (thinking tags stripped)
- `/thinking off`: Blocks reasoning entirely, shows only final answer
- Thinking tags (`<think>...</think>`) are always stripped from output
- Toggle via `/thinking`, `/thinking on`, or `/thinking off`

### Filtering Logic

Thinking is filtered in two places:

1. **`markdownToTelegramHtml()`** (format.ts:36-41) — strips `<think>...</think>` blocks from content before HTML conversion. Incomplete tags (no closing `</think>`) are also stripped.

2. **`handlePartUpdated()`** (message.ts:266-273) — checks `chatState.showThinking` for reasoning parts. When `showThinking=false`, the entire reasoning part is blocked via `blockedMessageIds.add()`.

### Part Type Handling

When AI streams thinking, it sends two separate parts:
1. A reasoning part (type = "reasoning")
2. A text part (type = "text")

**Architecture (Delta vs Updated separation)**:
- `handlePartDelta()`: ONLY accumulates text into `partTextAccumulator`, NEVER sends
- `handlePartUpdated()`: Determines part type, creates stream, sends initial message, starts edit timer
- When reasoning transitions to text (same messageID), a NEW Telegram message is sent for the text part — the reasoning message stays as-is
- `partTypeMap: Map<string, string>` tracks `partID → "text"|"reasoning"`
- `completedReasoningMessages: Set<string>` tracks finalized reasoning messages
- `blockedMessageIds: Set<string>` tracks reasoning blocked by `/thinking off`
- `recentContentMap: Map<string, string>` deduplicates by content hash to prevent duplicate sends

---

## CAVEMAN MODE

CAVEMAN MODE is a communication style used during development — short, direct sentences without articles, filler, or pleasantries.

**Rules**:
- Drop articles: "a", "an", "the"
- Drop filler: "please", "thanks", "great", "awesome"
- Drop pleasantries: "hey", "hi", "hello"
- Short direct sentences
- Code comments and docs follow same style

**Example**:
```
// Instead of:
/**
 * This function handles the thinking content filtering.
 * It checks if showThinking is enabled and skips the reasoning parts.
 */

// Write:
/**
 * Filter thinking content based on showThinking setting.
 * Skip reasoning parts when disabled.
 */
```

### /caveman Command

Telegram users can toggle caveman mode via `/caveman` command:

| Command | Effect |
|---------|--------|
| `/caveman` | Cycle: off → lite → full → ultra |
| `/caveman off` | Disable caveman mode |
| `/caveman lite` | Light brevity hints |
| `/caveman full` | Full caveman style |
| `/caveman ultra` | Extreme brevity |

Each level prepends a prompt prefix to the AI request, influencing response style. The plugin also detects `CAVEMAN MODE` tags in thinking content (see `message.ts` thinking patterns).

---

## Recent Fixes (Session 2026-04-12)

### 1. Model Auto-Selection on Auto-Attach
**Issue**: When auto-attaching to existing session, bot selected default model instead of session's model.  
**Fix**: Query `session.messages()` to extract model from last assistant message (user model > assistant model > default config).  
**Files**: `commands.ts`, `messages.ts`

### 2. Thinking Content Filter
**Issue**: Thinking messages sent then retracted when `/thinking off`. Pattern matching didn't cover kimi's backtick format.  
**Fix**: 
- Multiple pattern detection: XML `<thinking>`, kimi `  thinking `, caveman mode
- Filter in both `handlePartDelta` and `handlePartUpdated`
- Skip sending if `showThinking=false`
**Files**: `message.ts`

### 3. Part Type Preservation & Delta/Updated Separation
**Issue**: Reasoning messages deleted when text part arrived with different messageID. `partType` overwritten by text parts. Delta and Updated handlers both called `updateChatStream`, causing duplicates and race conditions.
**Fix**:
- Delta handler accumulates text only, NEVER sends or creates streams
- Updated handler creates streams, sends initial message, starts edit timer
- `partType` preserved per-part in `partTypeMap: Map<string, string>`
- Text-after-reasoning detection: when `partType === "reasoning"` transitions to `"text"`, reasoning message stays as-is and a NEW message is sent for text
- `completedReasoningMessages: Set<string>` tracks finalized reasoning messageIDs
- `blockedMessageIds: Set<string>` tracks reasoning blocked by `/thinking off`
- Content hash deduplication via `recentContentMap` to prevent duplicate sends
**Files**: `message.ts`

### 4. Test Suite
- 10 test files covering thinking filtering, part type preservation, model selection, streaming
- Tests for model auto-selection, thinking patterns, part type preservation, command handling
- **Config**: `vitest.config.ts` excludes `dist/` to prevent double-running
- **Build**: `tsconfig.json` excludes tests from dist output (`include: ["src/**/*"]`)

---

## Earlier Fixes (Pre-Session 2026-04-12)

### 1. Thinking Tags Stripped from Telegram Messages
**File**: `src/utils/format.ts`
**Issue**: `<think>` tags in OpenCode responses appeared in Telegram messages
**Fix**:
- Regex strips complete `<think>...</think>` blocks
- Conditional stripping of incomplete `<think>` tags when no closing tag exists
- Prevents HTML-escaped `<think>` from appearing in output

### 2. Permission Tool Name Shows Correct Name
**File**: `src/hooks/permission.ts`
**Issue**: Permission requests showed "unknown Permission for: unknown"
**Fix**: Check `props.permission` field first (contains "bash", "read_file", etc.), fallback to `props.tool`, `props.name`

### 3. Messages Flow to Telegram
**File**: `src/hooks/message.ts`
**Issue**: Messages not appearing on Telegram — thinking content stripped everything
**Fix**: Proper thinking tag handling in `markdownToTelegramHtml()`, skip reasoning parts when `showThinking` disabled, Delta/Updated separation (delta accumulates only, updated sends), prevent stream overwrites

### 4. Debug Logging Conditional
**Files**: `src/utils/format.ts`, `src/hooks/message.ts`, `src/hooks/permission.ts`
**Change**: All `dbg()` calls check `DEBUG_ENABLED` flag

**Behavior**:

TUI (OpenCode Interface):
- ALWAYS shows full conversation including thinking (grayed)
- Thinking is part of OpenCode's native display
- Not affected by Telegram `/thinking` setting

Telegram:
- `/thinking on`: Shows thinking content stripped of tags
- `/thinking off`: Hides thinking content entirely, shows only final response

---

## Potential Concerns

| Issue | Severity | Details |
|-------|----------|---------|
| **Test coverage** | Medium | 10 test files covering model auto-selection, thinking filtering, part type preservation, streaming, command handling |
| **No TypeScript config** | Medium | No `tsconfig.json`; relies on OpenCode's build pipeline |
| **`as any` casts** | Medium | Several SDK response handlers use `as any` (e.g., `sdkError(result as any)`) |
| **Unbounded in-memory maps** | Low | `chatStates`, `callbackRegistry`, `sentPermissions`, `sentToolMessages`, `assistantMessageIds` grow without hard bounds (some have cleanup sweeps) |
| **No linting/formatting** | Low | No ESLint, Prettier, or biome config |

---

## Quick Start

1. Add to your `opencode.json`:
   ```json
   { "plugin": ["/path/to/opencode-telegram-plugin"] }
   ```
2. Install dependencies: `bun install`
3. Configure bot token via `/telegram set-token <TOKEN>` inside OpenCode
4. (Optional) Restrict access: `/telegram set-users <your_telegram_id>`
5. Restart OpenCode
6. Message your bot on Telegram with `/start`
