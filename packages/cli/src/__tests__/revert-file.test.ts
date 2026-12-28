import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Storage } from '@mklamine/hawkeye-core';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { revertEvent } from '../revert-file.js';

let root: string;
let project: string;
let storage: Storage;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'hawkeye-revert-')));
  project = join(root, 'project');
  mkdirSync(project);
  writeFileSync(join(project, 'a.txt'), 'committed\n');
  writeFileSync(join(root, 'outside.txt'), 'new');
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: project });
  git('init', '-q');
  git('add', '.');
  git('commit', '-qm', 'first');
  storage = new Storage(join(root, 'traces.db'));
  storage.createSession({
    id: 's',
    objective: 'x',
    startedAt: new Date(),
    status: 'recording',
    metadata: { agent: 'test', workingDir: project },
    totalCostUsd: 0,
    totalTokens: 0,
    totalActions: 0,
  });
});
afterEach(() => {
  storage.close();
  rmSync(root, { recursive: true, force: true });
});

function changed(path: string, contentBefore?: string, contentAfter?: string): string {
  storage.appendEvent({
    id: path,
    sessionId: 's',
    timestamp: new Date(),
    type: 'file_write',
    data: { path, action: 'write', contentBefore, contentAfter } as never,
    durationMs: 0,
    costUsd: 0,
  });
  return path;
}

it('never runs a command hidden in a file name', () => {
  const mark = join(root, 'ran');
  for (const name of [`$(touch ${mark})`, `x"; touch ${mark}; "`, `\`touch ${mark}\``])
    revertEvent(storage, changed(name), project);
  expect(existsSync(mark)).toBe(false);
});

it('puts back an edit exactly, or the file of the last commit', () => {
  const file = join(project, 'a.txt');
  writeFileSync(file, 'one new three');
  expect(revertEvent(storage, changed('a.txt', 'cost: $& $1', 'new'), project)).toMatchObject({
    ok: true,
    method: 'reverse-edit',
  });
  expect(readFileSync(file, 'utf8')).toBe('one cost: $& $1 three');
  expect(revertEvent(storage, changed(file), project)).toMatchObject({ method: 'git-checkout' });
  expect(readFileSync(file, 'utf8')).toBe('committed\n');
});

it('leaves files outside the project alone, links included', () => {
  symlinkSync(join(root, 'outside.txt'), join(project, 'link.txt'));
  for (const path of ['../outside.txt', join(root, 'outside.txt'), 'link.txt'])
    expect(revertEvent(storage, changed(path, 'old', 'new'), project)).toMatchObject({
      ok: false,
      reason: 'outside',
    });
  expect(readFileSync(join(root, 'outside.txt'), 'utf8')).toBe('new');
});
