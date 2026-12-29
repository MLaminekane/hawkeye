import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { Guard } from './guard.js';

let root: string;
let guard: Guard;
const before = process.env.HAWKEYE_HOME;

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'hawkeye-freeze-')));
  process.env.HAWKEYE_HOME = join(root, 'guard');
  guard = await Guard.open(root);
  guard.store.freeze('incident', 'lea');
});
afterEach(() => {
  guard.close();
  rmSync(root, { recursive: true, force: true });
  if (before === undefined) delete process.env.HAWKEYE_HOME;
  else process.env.HAWKEYE_HOME = before;
});

const check = (tool: string, input: Record<string, unknown>) =>
  guard.check({ tool, input, session: 'one', agent: 'claude-code', cwd: root, interactive: true });

it('does not promise more than a freeze lets through', async () => {
  const { decision, reason } = await check('Bash', { command: 'touch a' });
  expect(decision).toBe('deny');
  const named = /such as (.+?)\. Anything else/.exec(reason)![1]!.split(/, | and /);
  expect(named).toEqual(['ls', 'cat', 'grep', 'git status']);
  for (const command of named) {
    const line = command === 'grep' ? 'grep x a.txt' : command === 'cat' ? 'cat a.txt' : command;
    expect((await check('Bash', { command: line })).decision, line).toBe('allow');
  }
  expect((await check('Read', { file_path: join(root, 'a.txt') })).decision).toBe('allow');
});

it.each([
  ['Bash', { command: 'sed -n 1,5p a.txt' }],
  ['mcp__notes__list', {}],
])('says that %s is refused even when it would only read', async (tool, input) => {
  const { decision, reason } = await check(tool, input);
  expect(decision).toBe('deny');
  expect(reason).toContain('Anything else is refused, even when it would only read.');
});
