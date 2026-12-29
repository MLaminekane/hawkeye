import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Storage } from '@mklamine/hawkeye-core';
import { estimateMessageCost, readClaudeCodeUsage } from '../../hook/usage.js';
import { getStableNodePath } from '../../hook-config.js';

describe('hook cost tracking', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'hawkeye-usage-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('prices each transcript response with its own model', () => {
    const line = (id: string, model: string) =>
      JSON.stringify({
        type: 'assistant',
        message: { id, model, usage: { input_tokens: 100_000, output_tokens: 0 } },
      });
    const transcript = join(dir, 'session.jsonl');
    writeFileSync(
      transcript,
      [line('a', 'claude-opus-5-6'), line('b', 'claude-haiku-5-5')].join('\n'),
    );

    const usage = readClaudeCodeUsage('unused', 0, transcript);
    expect(usage?.inputTokens).toBe(200_000);
    expect(usage?.costUsd).toBeCloseTo(0.4 + 0.01);
  });

  it('leaves out what came before the recording and what was already counted', () => {
    const line = (id: string, timestamp: string) =>
      JSON.stringify({
        type: 'assistant',
        timestamp,
        message: { id, model: 'claude-opus-5-6', usage: { input_tokens: 1000, output_tokens: 0 } },
      });
    const transcript = join(dir, 'resumed.jsonl');
    writeFileSync(
      transcript,
      [
        line('last week', '2026-12-20T10:00:00Z'),
        line('billed', '2026-12-28T10:00:01Z'),
        line('new', '2026-12-28T10:00:02Z'),
      ].join('\n'),
    );
    const usage = readClaudeCodeUsage('unused', 0, transcript, {
      since: '2026-12-28T10:00:00Z',
      counted: 'billed',
    });
    expect(usage?.inputTokens).toBe(1000);
    expect(usage?.messageId).toBe('new');
  });

  it('reads half a line again once the agent has finished it', () => {
    const line = (id: string) =>
      JSON.stringify({
        type: 'assistant',
        message: { id, model: 'claude-opus-5-6', usage: { input_tokens: 1000, output_tokens: 0 } },
      });
    const transcript = join(dir, 'growing.jsonl');
    writeFileSync(transcript, `${line('one')}\n${line('two').slice(0, 40)}`);
    const read = readClaudeCodeUsage('unused', 0, transcript);
    expect(read).toMatchObject({ messageId: 'one', newOffset: line('one').length + 1 });
    writeFileSync(transcript, `${line('one')}\n${line('two')}\n`);
    expect(readClaudeCodeUsage('unused', read!.newOffset, transcript)?.messageId).toBe('two');
  });

  it('counts attributed file cost without adding it to the session total', () => {
    const storage = new Storage(join(dir, 'traces.db'));
    storage.createSession({
      id: 's',
      objective: 'cost',
      startedAt: new Date(),
      status: 'recording',
      metadata: { agent: 'test', workingDir: dir },
      totalCostUsd: 0,
      totalTokens: 0,
      totalActions: 0,
    });
    const event = { sessionId: 's', timestamp: new Date(), durationMs: 0 };
    storage.insertEvent({
      ...event,
      id: 'tool',
      sequence: 1,
      type: 'file_write',
      data: { path: 'a.ts', attributedCostUsd: 0.62 } as never,
      costUsd: 0,
    });
    storage.insertEvent({
      ...event,
      id: 'llm',
      sequence: 2,
      type: 'llm_call',
      data: { totalTokens: 1 } as never,
      costUsd: 0.62,
    });

    const files = storage.getCostByFile('s');
    const stats = storage.getSessionStats('s');
    storage.close();
    expect(files.ok && files.value[0].cost).toBeCloseTo(0.62);
    expect(stats.ok && stats.value.total_cost_usd).toBeCloseTo(0.62);
  });

  it('prices GPT models at their own rate and unknown models at the default rate', () => {
    const tokens = { input: 100_000, output: 0 };
    expect(estimateMessageCost('gpt-6.1-terra', tokens)).toBeCloseTo(0.1);
    expect(estimateMessageCost('some-future-model', tokens)).toBeCloseTo(0.2);
  });
});

describe('getStableNodePath', () => {
  const cellar = '/opt/homebrew/Cellar/node/26.3.0/bin/node';

  it('replaces a versioned Homebrew path with the stable link', () => {
    expect(getStableNodePath(cellar, () => true)).toBe('/opt/homebrew/opt/node/bin/node');
  });

  it('keeps the original path when there is no stable link or no Homebrew', () => {
    expect(getStableNodePath(cellar, () => false)).toBe(cellar);
    expect(getStableNodePath('/usr/local/bin/node', () => true)).toBe('/usr/local/bin/node');
  });
});
