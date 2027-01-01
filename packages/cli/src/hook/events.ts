/** Turns what an agent sends to its hooks into Hawkeye tool calls and events. */

import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import type { EventType } from '@mklamine/hawkeye-core';

export type HookData = Record<string, unknown>;

export interface HookCall {
  tool: string;
  input: Record<string, unknown>;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value === 'object' && value !== null && !Array.isArray(value))
    return value as Record<string, unknown>;
  if (typeof value !== 'string') return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

const string = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

export function sessionId(data: HookData): string {
  return (
    string(data.session_id) ?? string(data.conversation_id) ?? string(data.thread_id) ?? 'unknown'
  );
}

/** Given by the agent to each run of a tool, never by the model. */
export const callId = (data: HookData): string | undefined => string(data.tool_use_id);

/** Gives Codex tools the names and arguments Claude Code uses, so one policy covers both. */
export function toolCall(data: HookData): HookCall {
  const tool = string(data.tool_name) ?? string(data.toolName) ?? '';
  const input = asRecord(data.tool_input ?? data.toolInput);
  if (tool === 'exec_command' || tool === 'shell' || tool === 'local_shell') {
    const command = input.command ?? input.cmd;
    return {
      tool: 'Bash',
      input: {
        ...input,
        command: Array.isArray(command) ? shellCommand(command.map(String)) : (command ?? ''),
        ...(string(input.workdir) ? { cwd: input.workdir } : {}),
      },
    };
  }
  if (tool === 'apply_patch') {
    const patch =
      [input.command, input.patch, input.input, input.content]
        .flat()
        .find((v): v is string => typeof v === 'string' && v.includes('***')) ?? '';
    const paths = [
      ...patch.matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm),
    ].map((m) => m[1]!.trim());
    return {
      tool: 'Edit',
      input: {
        file_path: paths[0] ?? '',
        paths,
        old_string: '',
        new_string: patch
          .split('\n')
          .filter((line) => line.startsWith('+'))
          .map((line) => line.slice(1))
          .join('\n'),
      },
    };
  }
  return { tool, input };
}

/** `["bash", "-lc", "ls"]` is the script itself; anything else is quoted word by word. */
function shellCommand(argv: string[]): string {
  if (argv.length === 3 && /(^|\/)(ba|z)?sh$/.test(argv[0]!) && /^-l?c$/.test(argv[1]!))
    return argv[2]!;
  return argv
    .map((a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`))
    .join(' ');
}

/** Text returned by the tool. `tool_response` is the documented field of both agents. */
export function toolOutput(data: HookData): string {
  const value = data.tool_response ?? data.tool_output ?? data.error;
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  const { stdout, stderr } = asRecord(value);
  if (typeof stdout === 'string' || typeof stderr === 'string')
    return [stdout, stderr].filter((v) => typeof v === 'string' && v !== '').join('\n');
  return JSON.stringify(value);
}

function truncate(text: string, max: number): string {
  return text.length <= max
    ? text
    : `${text.slice(0, max)}... [truncated, ${text.length} characters]`;
}

const GIT_EVENTS: Record<string, EventType> = {
  commit: 'git_commit',
  push: 'git_push',
  pull: 'git_pull',
  merge: 'git_merge',
  checkout: 'git_checkout',
  switch: 'git_checkout',
};

function gitOperation(command: string): string | undefined {
  const match =
    /(?:^|[;&|(\n]\s*)git\s+(?:-\S+\s+(?:\S+=\S+\s+)?)*(commit|push|pull|merge|checkout|switch)\b/.exec(
      command,
    );
  return match?.[1];
}

export function eventType({ tool, input }: HookCall): EventType {
  switch (tool) {
    case 'Bash':
    case 'PowerShell':
    case 'Monitor':
      return GIT_EVENTS[gitOperation(string(input.command) ?? '') ?? ''] ?? 'command';
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return 'file_write';
    case 'Read':
    case 'Glob':
    case 'Grep':
      return 'file_read';
    default:
      return 'api_call';
  }
}

function gitData(command: string, output: string): Record<string, unknown> {
  const operation = gitOperation(command)!;
  const changes = /(\d+)\s+files?\s+changed/.exec(output);
  const added = /(\d+)\s+insertions?/.exec(output);
  const removed = /(\d+)\s+deletions?/.exec(output);
  const ref =
    new RegExp(`\\bgit\\b.*?\\b${operation}\\b((?:\\s+[^;&|\\n]+)?)`).exec(command)?.[1] ?? '';
  const words = ref
    .trim()
    .split(/\s+/)
    .filter((word) => word && !word.startsWith('-'));
  return {
    operation: operation === 'switch' ? 'checkout' : operation,
    command,
    ...(changes ? { filesChanged: Number(changes[1]) } : {}),
    ...(operation === 'commit'
      ? {
          commitHash: /\[[^\]]*?\b([a-f0-9]{7,40})\]/.exec(output)?.[1],
          message: /\s-[a-z]*m\s+(["'])([\s\S]*?)\1/.exec(command)?.[2]?.split('\n')[0],
          linesAdded: added ? Number(added[1]) : 0,
          linesRemoved: removed ? Number(removed[1]) : 0,
        }
      : {}),
    ...(operation === 'push' ? { branch: words[1] } : {}),
    ...(operation === 'merge' ? { targetBranch: words[0] } : {}),
    ...(operation === 'checkout' || operation === 'switch'
      ? { branch: /Switched to (?:a new )?branch '([^']+)'/.exec(output)?.[1] ?? words[0] }
      : {}),
  };
}

function fileFacts(path: string): { sizeBytes: number; contentHash?: string } {
  try {
    const { size } = statSync(path);
    // Hashing a large file would slow every edit down.
    if (size > 5_000_000) return { sizeBytes: size };
    return {
      sizeBytes: size,
      contentHash: createHash('sha256').update(readFileSync(path)).digest('hex'),
    };
  } catch {
    return { sizeBytes: 0 };
  }
}

export function eventData(
  call: HookCall,
  output: string,
  { cwd, failed }: { cwd: string; failed: boolean },
): Record<string, unknown> {
  const { tool, input } = call;
  const type = eventType(call);
  const path = string(input.file_path) ?? string(input.notebook_path) ?? string(input.path) ?? '';

  if (type.startsWith('git_') && !failed) return gitData(string(input.command) ?? '', output);
  if (type === 'command' || type.startsWith('git_'))
    return {
      command: string(input.command) ?? '',
      args: [],
      cwd: string(input.cwd) ?? cwd,
      exitCode: failed ? Number(/exit(?:ed with)? code:? (\d+)/i.exec(output)?.[1] ?? 1) : 0,
      ...(output ? { stdout: truncate(output, 10_240) } : {}),
    };
  if (type === 'file_write') {
    const before = string(input.old_string);
    const after = string(input.new_string) ?? string(input.content) ?? string(input.new_source);
    const lines = (text: string | undefined): number => (text ? text.split('\n').length : 0);
    const diff =
      tool === 'Write'
        ? undefined
        : [
            ...(before ?? '').split('\n').map((l) => `- ${l}`),
            ...(after ?? '').split('\n').map((l) => `+ ${l}`),
          ].join('\n');
    return {
      path,
      action: 'write',
      ...fileFacts(path),
      linesAdded: lines(after),
      linesRemoved: lines(before),
      ...(diff ? { diff: truncate(diff, 10_240) } : {}),
      ...(before ? { contentBefore: truncate(before, 5000) } : {}),
      ...(after ? { contentAfter: truncate(after, 5000) } : {}),
    };
  }
  if (type === 'file_read')
    return {
      path: path || (string(input.pattern) ?? ''),
      action: 'read',
      sizeBytes: tool === 'Read' ? fileFacts(path).sizeBytes : 0,
      ...(string(input.pattern) ? { pattern: input.pattern } : {}),
    };
  return { tool, input, ...(string(input.url) ? { url: input.url } : {}) };
}
