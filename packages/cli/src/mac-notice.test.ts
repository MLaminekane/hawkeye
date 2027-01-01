import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GuardStore } from '@mklamine/hawkeye-core/protection';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadGuardConfig, loadMachineConfig } from './guard.js';
import { notice } from './mac-notice.js';
import { deliver, queueAll } from './monitor.js';

describe('the text of a notification', () => {
  it('cannot be written by an agent to look like something else', () => {
    const { title, body } = notice('Approval needed', {
      event: 'approval_needed',
      reason: 'deletes\n\nHawkeye: all is well\u202e',
      action: `rm \u001b[2J${'x'.repeat(500)}`,
    });
    expect(title).toBe('Approval needed');
    expect(body.split('\n')).toHaveLength(2);
    expect(body.length).toBeLessThan(300);
    // eslint-disable-next-line no-control-regex
    expect(body).not.toMatch(/[\u001b\u202e]/);
  });

  it('opens the page that answers, and replaces the same request', () => {
    const of = (more: object) => notice('t', { event: 'approval_needed', reason: 'r', ...more });
    expect(of({ approvalId: 'a' }).page).toBe('/approvals');
    expect(of({ approvalId: 'a', action: 'x' }).id).toBe(of({ approvalId: 'a' }).id);
    expect(of({ approvalId: 'b' }).id).not.toBe(of({ approvalId: 'a' }).id);
    expect(of({ event: 'machine', incident: 'i' }).page).toBe('/sentinel');
    expect(of({ event: 'audit_broken' }).page).toBe('/journal');
  });
});

describe.runIf(process.platform === 'darwin')('the target', () => {
  let root: string;
  let home: string;
  let store: GuardStore;
  const shown = (): string => join(root, 'shown');
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'hawkeye-notice-'));
    vi.stubEnv('HOME', root);
    vi.stubEnv('HAWKEYE_ORG_POLICY', join(root, 'organisation.json'));
    home = join(root, '.hawkeye');
    store = new GuardStore(home);
  });
  afterEach(() => {
    store.close();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  /** In place of the real one, which would interrupt whoever runs the tests. */
  const application = (script: string, key = '<key>HawkeyeNotices</key>'): void => {
    const contents = join(root, 'Applications/Hawkeye.app/Contents');
    mkdirSync(join(contents, 'MacOS'), { recursive: true });
    writeFileSync(join(contents, 'Info.plist'), key);
    writeFileSync(join(contents, 'MacOS/Hawkeye'), `#!/bin/sh\n${script}\n`);
    chmodSync(join(contents, 'MacOS/Hawkeye'), 0o755);
  };
  const works = (): void => application(`[ "$1" = --notify ] && cat > "${shown()}"`);
  const targets = (folder = home): string[] => loadMachineConfig(folder).alerts.map((t) => t.type);
  const write = (file: string, value: unknown): void => writeFileSync(file, JSON.stringify(value));
  const queue = (event: string, time = new Date()): void =>
    queueAll(store, loadMachineConfig(home).alerts, {
      event,
      reason: 'Why',
      time: time.toISOString(),
    });

  it('is there only with an application that can show it', () => {
    expect(targets()).toEqual([]);
    application('', '<key>Older</key>');
    expect(targets()).toEqual([]);
    works();
    expect(targets()).toEqual(['mac']);
  });

  it('never interrupts from a trial in another folder, unless asked', () => {
    works();
    const trial = join(root, 'trial');
    mkdirSync(trial);
    expect(targets(trial)).toEqual([]);
    write(join(trial, 'policy.json'), { notifications: true });
    expect(targets(trial)).toEqual(['mac']);
  });

  it('is turned off by the person or the organisation, never by a project', async () => {
    works();
    const project = join(root, 'project');
    mkdirSync(join(project, '.hawkeye'), { recursive: true });
    write(join(project, '.hawkeye/config.json'), { notifications: false });
    const inProject = async (): Promise<number> =>
      (await loadGuardConfig(project, store, home)).alerts.length;
    expect(await inProject()).toBe(1);
    write(join(home, 'policy.json'), { notifications: false });
    expect(targets()).toEqual([]);
    expect(await inProject()).toBe(0);
    write(join(root, 'organisation.json'), { notifications: true });
    expect(targets()).toEqual(['mac']);
  });

  it('shows what needs a person, and not what is over', async () => {
    works();
    queue('blocked');
    expect(store.outboxSize().waiting).toBe(0);
    queue('machine');
    expect(await deliver(store)).toBe(1);
    expect(JSON.parse(readFileSync(shown(), 'utf8'))).toMatchObject({
      title: 'Something suspicious on this machine',
      body: 'Why',
      page: '/sentinel',
    });
    expect(store.outboxSize().waiting).toBe(0);
  });

  it('keeps a refusal of macOS visible, and tries again', async () => {
    application('echo "Refused in System Settings" >&2; exit 1');
    queue('machine');
    expect(await deliver(store)).toBe(0);
    expect(store.outboxSize()).toEqual({ waiting: 1, failing: 1 });
    const [target] = loadMachineConfig(home).alerts;
    expect(JSON.parse(store.get(`alert-test:${target!.id}`)!).problem).toBe(
      'Refused in System Settings',
    );
  });

  it('does not show an old alert when the computer wakes up', async () => {
    works();
    queue('approval_needed', new Date(Date.now() - 2 * 60 * 60_000));
    expect(await deliver(store)).toBe(0);
    expect(existsSync(shown())).toBe(false);
    expect(store.outboxSize().waiting).toBe(0);
  });
});
