/** Token usage and cost of Claude Code, read from the transcript it writes. */

import { closeSync, existsSync, fstatSync, openSync, readSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_CLAUDE_MODEL,
  DEFAULT_LLM_COST_REGISTRY,
  estimateCostBreakdown,
  loadLlmCostRegistry,
  resolveModelPricing,
  type LlmCostRegistry,
} from '@mklamine/hawkeye-core';

export const DEFAULT_MODEL = DEFAULT_CLAUDE_MODEL;

interface MessageTokens {
  input: number;
  output: number;
  cacheCreate?: number;
  cacheRead?: number;
}

let costRegistry: LlmCostRegistry | undefined;

function getCostRegistry(): LlmCostRegistry {
  if (!costRegistry) {
    try {
      costRegistry = loadLlmCostRegistry();
    } catch {
      // An unreadable custom registry must not stop the hook from recording.
      costRegistry = DEFAULT_LLM_COST_REGISTRY;
    }
  }
  return costRegistry;
}

/** Cost of one API response, cache rates included. Unknown models use the default's rates. */
export function estimateMessageCost(
  model: string,
  { input, output, cacheCreate = 0, cacheRead = 0 }: MessageTokens,
): number {
  const registry = getCostRegistry();
  return estimateCostBreakdown({
    model: resolveModelPricing(model, registry) ? model : DEFAULT_MODEL,
    inputTokens: input + cacheCreate + cacheRead,
    outputTokens: output,
    cacheCreationInputTokens: cacheCreate,
    cacheReadInputTokens: cacheRead,
    registry,
  }).totalUsd;
}

// ── Claude Code JSONL reader — real token usage ──

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

interface ClaudeCodeUsageResult {
  inputTokens: number;
  outputTokens: number;
  cacheCreateTokens: number;
  cacheReadTokens: number;
  costUsd: number;
  model: string;
  messageId: string | null;
  newOffset: number;
}

/**
 * Read real token usage from Claude Code's JSONL conversation files.
 * Claude Code writes every API response (with full usage data) to:
 *   ~/.claude/projects/<encoded-cwd>/<sessionId>.jsonl
 *
 * Reads from `fromOffset` to end-of-file for efficiency (avoids re-parsing
 * the entire file on each hook invocation). Returns the delta usage since
 * the last read plus the latest assistant message ID (to deduplicate
 * multi-tool responses from a single API call).
 *
 * `since` leaves out what came before the recording: a resumed conversation starts with a
 * transcript that can hold days of work. `counted` is a response already billed, written again
 * because its last lines came later.
 */
export function readClaudeCodeUsage(
  claudeSessionId: string,
  fromOffset: number,
  transcriptPath?: string,
  { since, counted }: { since?: string; counted?: string } = {},
): ClaudeCodeUsageResult | null {
  // Hooks receive the transcript path; rebuild it only when it is missing.
  // Claude Code encodes the project path by replacing / with -
  const jsonlPath =
    transcriptPath ||
    join(
      homedir(),
      '.claude',
      'projects',
      process.cwd().replace(/\//g, '-'),
      `${claudeSessionId}.jsonl`,
    );

  if (!existsSync(jsonlPath)) return null;

  try {
    const fd = openSync(jsonlPath, 'r');
    const stats = fstatSync(fd);

    if (stats.size <= fromOffset) {
      closeSync(fd);
      return null;
    }

    const readSize = stats.size - fromOffset;
    const buffer = Buffer.alloc(readSize);
    readSync(fd, buffer, 0, readSize, fromOffset);
    closeSync(fd);

    // The agent may still be writing its last line. Half a line is read again next time.
    const complete = buffer.lastIndexOf('\n') + 1;
    const end = isJson(buffer.toString('utf8', complete)) ? readSize : complete;
    const lines = buffer
      .toString('utf8', 0, end)
      .split('\n')
      .filter((l) => l.trim());

    // Claude Code writes streaming updates — same message ID appears multiple
    // times (partial then final). Deduplicate by message ID, keeping last entry.
    const byMsgId = new Map<
      string,
      { input: number; output: number; cacheCreate: number; cacheRead: number; model: string }
    >();
    let lastMsgId: string | null = null;
    let model = DEFAULT_MODEL;

    for (const line of lines) {
      try {
        const entry = JSON.parse(line);
        if (entry.type === 'assistant' && entry.message?.usage) {
          if (since && Date.parse(entry.timestamp) < Date.parse(since)) continue;
          const u = entry.message.usage;
          const msgId = entry.message.id || entry.uuid || `anon-${byMsgId.size}`;
          model = entry.message.model || model;
          lastMsgId = msgId;
          // Overwrite — last entry for this message has final token counts
          byMsgId.set(msgId, {
            input: u.input_tokens ?? 0,
            output: u.output_tokens ?? 0,
            cacheCreate: u.cache_creation_input_tokens ?? 0,
            cacheRead: u.cache_read_input_tokens ?? 0,
            model: entry.message.model || model,
          });
        }
      } catch {
        continue;
      }
    }

    if (counted) byMsgId.delete(counted);

    // Sum across deduplicated messages
    let totalInput = 0;
    let totalOutput = 0;
    let totalCacheCreate = 0;
    let totalCacheRead = 0;
    let costUsd = 0;
    for (const v of byMsgId.values()) {
      // Price each response on its own: models can differ, and long-context rates are per request.
      costUsd += estimateMessageCost(v.model, v);
      totalInput += v.input;
      totalOutput += v.output;
      totalCacheCreate += v.cacheCreate;
      totalCacheRead += v.cacheRead;
    }

    return {
      inputTokens: totalInput,
      outputTokens: totalOutput,
      cacheCreateTokens: totalCacheCreate,
      cacheReadTokens: totalCacheRead,
      costUsd,
      model,
      messageId: lastMsgId,
      newOffset: fromOffset + end,
    };
  } catch {
    return null;
  }
}
