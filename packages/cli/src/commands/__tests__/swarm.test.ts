import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SwarmConfig } from '@mklamine/hawkeye-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runSwarm } from '../swarm.js';

let repo: string;

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf-8', stdio: 'pipe' }).trim();
}

/** Two agents running `script <name>`; the second depends on the first. */
function makeConfig(script: string, autoMerge = true): SwarmConfig {
  const path = join(repo, 'agent.sh');
  writeFileSync(path, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  git('add', '-A');
  git('commit', '-qm', 'init');
  const agent = (name: string) => ({
    name,
    role: 'worker' as const,
    description: name,
    command: `${path} ${name}`,
    scope: { include: ['**/*'] },
    timeout: 20,
  });
  return {
    name: 'test',
    description: 'test',
    objective: 'test',
    mergeStrategy: 'sequential',
    autoMerge,
    timeout: 20,
    agents: [agent('first'), agent('second')],
    tasks: [
      { id: 't1', agent: 'first', prompt: 'x', priority: 0 },
      { id: 't2', agent: 'second', prompt: 'x', priority: 1, dependsOn: ['t1'] },
    ],
  };
}

describe('runSwarm', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    repo = mkdtempSync(join(tmpdir(), 'hawkeye-swarm-'));
    git('init', '-q');
    git('config', 'user.name', 'test');
    git('config', 'user.email', 'test@example.com');
    writeFileSync(join(repo, '.gitignore'), '.hawkeye/\n');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(repo, { recursive: true, force: true });
  });

  it('merges work the agents left uncommitted', async () => {
    const result = await runSwarm(makeConfig('echo hi > "$1.txt"'), repo);

    expect(result.status).toBe('completed');
    expect(existsSync(join(repo, 'first.txt'))).toBe(true);
    expect(existsSync(join(repo, 'second.txt'))).toBe(true);
    expect(git('branch', '--list', 'swarm-*')).toBe('');
  });

  it('gives a dependent agent the work of the agent before it', async () => {
    const result = await runSwarm(
      makeConfig('[ "$1" = first ] && echo hi > first.txt || cp first.txt copy.txt'),
      repo,
    );

    expect(result.agents.map((a) => a.filesChanged)).toEqual([['first.txt'], ['copy.txt']]);
    expect(existsSync(join(repo, 'copy.txt'))).toBe(true);
  });

  it('keeps the branches when autoMerge is off', async () => {
    const result = await runSwarm(makeConfig('echo hi > "$1.txt"', false), repo);

    expect(result.status).toBe('completed');
    expect(existsSync(join(repo, 'first.txt'))).toBe(false);
    expect(git('show', `${result.agents[0].branch}:first.txt`)).toBe('hi');
  });

  it('keeps the work of an agent that failed and reports the swarm as failed', async () => {
    const result = await runSwarm(makeConfig('echo hi > "$1.txt"; exit 1'), repo);

    expect(result.status).toBe('failed');
    expect(git('show', `${result.agents[0].branch}:first.txt`)).toBe('hi');
  });
});
