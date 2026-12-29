import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Guard } from './guard.js';

const code = (target: string, more = ''): string =>
  `node -e 'const fs = require("fs"); console.log("/bin/sh"); fs.rmSync("${target}", { recursive: true });${more}'`;
const MINUTE = 60_000;

let root: string;
let project: string;
let guard: Guard;
const before = { home: process.env.HAWKEYE_HOME, options: process.env.NODE_OPTIONS };

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'hawkeye-named-')));
  project = join(root, 'app');
  mkdirSync(join(project, 'build/out'), { recursive: true });
  process.env.HAWKEYE_HOME = join(root, 'guard');
  delete process.env.NODE_OPTIONS;
  guard = await Guard.open(project);
});
afterEach(() => {
  vi.useRealTimers();
  guard.close();
  rmSync(root, { recursive: true, force: true });
  for (const [name, value] of [
    ['HAWKEYE_HOME', before.home],
    ['NODE_OPTIONS', before.options],
  ] as const)
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
});

const check = (command: string, interactive = true, session = 'one') =>
  guard.check({
    tool: 'Bash',
    input: { command },
    session,
    agent: 'claude-code',
    cwd: project,
    interactive,
  });
const request = (id: string | null) => guard.store.approval(id!)!;
const plainRefusal = async (command: string): Promise<void> => {
  const { decision, evaluation, approvalId } = await check(command);
  expect(decision).toBe('deny');
  expect(evaluation!.decision).toBe('deny');
  expect(request(approvalId).detail).toBeNull();
};

it('shows the exact command, the sensitive path, the real target and the reason', async () => {
  const command = code('build/out');
  const { decision, reason, evaluation, approvalId } = await check(command);
  expect(evaluation!.decision).toBe('ask');
  // Nothing runs before the answer.
  expect(decision).toBe('deny');
  const asked = request(approvalId);
  const target = evaluation!.facts.namedDeletion!.deletes[0]!;
  expect(target).toMatch(/\/app\/build\/out$/);
  expect(asked.action).toBe(command);
  expect(asked.detail).toMatchObject({ resources: [target], onceOnly: true, retry: true });
  for (const shown of [reason, asked.detail!.preview]) {
    expect(shown).toContain('/bin/sh');
    expect(shown).toContain(target);
    expect(shown).toContain('Read as text, both look alike');
  }
});

it('covers one run, even when a person chose "always"', async () => {
  const { approvalId } = await check(code('build/out'));
  guard.store.decide(approvalId!, true, 'always', 'lea');
  expect(request(approvalId).scope).toBe('once');
  expect((await check(code('build/out'), true, 'two')).decision).toBe('deny');
  expect((await check(code('build/out'))).decision).toBe('allow');
  expect((await check(code('build/out'))).decision).toBe('deny');
});

it('does not cover another target', async () => {
  mkdirSync(join(project, 'build/other'));
  const { approvalId } = await check(code('build/out'));
  guard.store.decide(approvalId!, true, 'once', 'lea');
  expect((await check(code('build/other'))).decision).toBe('deny');
});

it('refuses without a person, and when nobody answers in time', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const first = await check(code('build/out'), false);
  expect(first.decision).toBe('deny');
  vi.advanceTimersByTime(61 * MINUTE);
  expect(guard.store.decide(first.approvalId!, true, 'once', 'lea')).toBeNull();
  // A new question, because the old one can no longer be answered.
  const second = await check(code('build/out'), false);
  expect(second.decision).toBe('deny');
  expect(second.approvalId).not.toBe(first.approvalId);
  // A yes does not last either.
  guard.store.decide(second.approvalId!, true, 'once', 'lea');
  vi.advanceTimersByTime(16 * MINUTE);
  expect((await check(code('build/out'))).decision).toBe('deny');
});

it('forgets the yes when the target became a link', async () => {
  const { approvalId } = await check(code('build/out'));
  guard.store.decide(approvalId!, true, 'once', 'lea');
  rmSync(join(project, 'build/out'), { recursive: true });
  symlinkSync('/etc', join(project, 'build/out'));
  await plainRefusal(code('build/out'));
});

it('refuses what the disk makes doubtful', async () => {
  mkdirSync(join(root, 'elsewhere/x'), { recursive: true });
  symlinkSync(join(root, 'elsewhere'), join(project, 'inside'));
  symlinkSync('/nowhere', join(project, 'dangling'));
  await plainRefusal(code('inside/x'));
  await plainRefusal(code('inside'));
  await plainRefusal(code('dangling'));
  await plainRefusal(code('not-there'));
  await plainRefusal(code('build/out', ' fs.writeFileSync("inside/y", "y");'));
  process.env.NODE_OPTIONS = '--require=./x.js';
  await plainRefusal(code('build/out'));
});

it('refuses a command that a person could not read whole', async () => {
  writeFileSync(join(project, 'a.txt'), 'a');
  const say = (text: string): string => ` console.log("${text}");`;
  await plainRefusal(code('build/out', say('x '.repeat(1100))));
  await plainRefusal(code('build/out', say('a\u202eb')));
  await plainRefusal(code('build/out', say(`ghp_${'a1B2'.repeat(9)}`)));
});
