import type { Context } from "grammy";
import type { OpencodeClient } from "@opencode-ai/sdk/v2/client";
import { getChatState } from "../state/store.js";
import { safeSend } from "../utils/safeSend.js";
import { escapeHtml } from "../utils/format.js";
import { logDebug } from "../utils/debug.js";
import { chunkMessage } from "../utils/chunk.js";

let _client: OpencodeClient | null = null;

export function setClient(client: OpencodeClient): void {
  _client = client;
  logDebug("myModels: client set");
}

function getClient(): OpencodeClient {
  if (!_client) throw new Error("OpenCode client not initialized");
  return _client;
}

function sdkError(result: any): string | null {
  const err = result?.error;
  if (!err) return null;
  const msg = typeof err === "string" ? err : err.message;
  return msg;
}

/**
 * /my_models — Show connected providers and free models
 */
export async function myModelsCommand(ctx: Context): Promise<void> {
  const chatId = ctx.chat?.id;
  if (!chatId) return;

  try {
    const result = await getClient().provider.list();
    const errMsg = sdkError(result as any);
    if (errMsg) throw new Error(errMsg);
    const data = result.data as any;

    const providers = (data?.all ?? []) as Array<{ id: string; name: string; models: Record<string, { name?: string }> }>;
    const connectedSet = new Set((data?.connected ?? []) as string[]);

    logDebug(`myModelsCommand: total providers=${providers.length} connected=${connectedSet.size}`);

    // Filter: connected OR any model name includes "free"
    const filtered = providers.filter((p) => {
      if (connectedSet.has(p.id)) {
        logDebug(`myModelsCommand: provider ${p.id} is connected — include`);
        return true;
      }
      const modelList = Object.values(p.models ?? {});
      const hasFree = modelList.some((m) => (m.name ?? "").toLowerCase().includes("free"));
      if (hasFree) {
        logDebug(`myModelsCommand: provider ${p.id} has free model — include`);
      }
      return hasFree;
    });

    logDebug(`myModelsCommand: filtered providers count=${filtered.length}`);

    if (filtered.length === 0) {
      await safeSend(() =>
        ctx.reply(
          `No providers or models match your criteria (connected or free).`,
          { parse_mode: "HTML" }
        )
      );
      return;
    }

    let output = "<b>My Models:</b>\n\n";
    for (const p of filtered) {
      output += `🔹 <b>${escapeHtml(p.name ?? p.id)}</b>\n`;
      const modelEntries = Object.entries(p.models ?? {});
      if (modelEntries.length === 0) {
        output += "  <i>No models</i>\n";
      } else {
        for (const [id, model] of modelEntries) {
          const mName = (model as any).name ?? id;
          const isFree = mName.toLowerCase().includes("free");
          output += `  • <code>${escapeHtml(id)}</code> — ${escapeHtml(mName)}${isFree ? " 🆓" : ""}\n`;
        }
      }
      output += "\n";
    }

    // Chunk output if too long
  const chunks = chunkMessage(output);
    for (const chunk of chunks) {
      const sendResult = await safeSend(() => ctx.reply(chunk, { parse_mode: "HTML" }));
      if (!sendResult.ok) {
        logDebug(`myModelsCommand send failed: ${sendResult.reason}`);
        await safeSend(() =>
          ctx.reply(`❌ Send failed: ${escapeHtml(sendResult.reason)}`, { parse_mode: "HTML" })
        );
        break;
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logDebug(`myModelsCommand error: ${msg}`);
    await safeSend(() =>
      ctx.reply(`❌ Failed to fetch models: ${escapeHtml(msg)}`, { parse_mode: "HTML" })
    );
  }
}
