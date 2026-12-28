import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { Storage } from '@mklamine/hawkeye-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sandbox, type Sandbox } from './harness.js';

let box: Sandbox;
beforeEach(() => {
  box = sandbox();
  box.config({
    drift: { enabled: false },
    guardrails: [
      {
        name: 'no-canary',
        type: 'command_block',
        enabled: true,
        action: 'block',
        config: { patterns: ['touch canary-*'] },
      },
      {
        name: 'frozen',
        type: 'file_protect',
        enabled: true,
        action: 'block',
        config: { paths: ['frozen.txt'] },
      },
    ],
  });
});
afterEach(() => box.remove());

/** Runs a small Node program under `hawkeye record` and returns the JSON it prints. */
async function record(source: string): Promise<{ result: unknown; output: string }> {
  writeFileSync(join(box.project, 'agent.mjs'), source);
  const run = await box.start(['record', '-o', 'test', '--', process.execPath, 'agent.mjs']);
  const line = run.stdout.split('\n').find((l) => l.startsWith('RESULT '));
  return { result: line ? JSON.parse(line.slice(7)) : null, output: run.stdout + run.stderr };
}

describe('hawkeye record', () => {
  it('refuses forbidden commands whatever the way they are started', async () => {
    const { result, output } = await record(`
      import { exec, execSync, execFileSync, spawn, spawnSync } from 'node:child_process';
      import { promisify } from 'node:util';
      const failed = {};
      try { execSync('touch canary-1', { stdio: 'ignore' }); } catch { failed.execSync = true; }
      try { execFileSync('touch', ['canary-2'], { stdio: 'ignore' }); } catch { failed.execFileSync = true; }
      failed.spawnSync = spawnSync('touch', ['canary-3']).status === 126;
      failed.shell = spawnSync('touch canary-4', { shell: true }).status === 126;
      failed.spawn = await new Promise((r) => spawn('touch', ['canary-5']).on('close', (c) => r(c === 126)));
      failed.exec = await promisify(exec)('touch canary-6').then(() => false, () => true);
      failed.allowed = spawnSync('touch', ['fine']).status === 0;
      console.log('RESULT ' + JSON.stringify(failed));
    `);
    expect(result, output).toEqual({
      execSync: true,
      execFileSync: true,
      spawnSync: true,
      shell: true,
      spawn: true,
      exec: true,
      allowed: true,
    });
    for (let n = 1; n <= 6; n++) expect(existsSync(join(box.project, `canary-${n}`))).toBe(false);
  });

  it('refuses writes to protected files and keeps ordinary ones', async () => {
    writeFileSync(join(box.project, 'frozen.txt'), 'original');
    const { result, output } = await record(`
      import { writeFileSync, unlinkSync, writeFile, renameSync } from 'node:fs';
      import { writeFile as write } from 'node:fs/promises';
      const refused = async (run) => { try { await run(); return false; } catch (e) { return e.code; } };
      console.log('RESULT ' + JSON.stringify([
        await refused(() => writeFileSync('frozen.txt', 'x')),
        await refused(() => unlinkSync('frozen.txt')),
        await refused(() => renameSync('agent.mjs', 'frozen.txt')),
        await refused(() => write('frozen.txt', 'x')),
        await refused(() => new Promise((ok, no) => writeFile('frozen.txt', 'x', (e) => (e ? no(e) : ok())))),
        await refused(() => writeFileSync('other.txt', 'x')),
      ]));
    `);
    expect(result, output).toEqual(['EACCES', 'EACCES', 'EACCES', 'EACCES', 'EACCES', false]);
    expect(readFileSync(join(box.project, 'frozen.txt'), 'utf8')).toBe('original');
  });

  it('refuses requests outside the allowlist and records what was blocked', async () => {
    let hits = 0;
    const server = createServer((_, res) => {
      hits++;
      res.end('ok');
    }).listen(0, '127.0.0.1');
    await new Promise((done) => server.on('listening', done));
    const { port } = server.address() as AddressInfo;
    box.config({
      drift: { enabled: false },
      guardrails: [
        {
          name: 'network',
          type: 'network_lock',
          enabled: true,
          action: 'block',
          config: { allowedHosts: ['allowed.example'], blockedHosts: [] },
        },
      ],
    });
    try {
      const { result, output } = await record(`
        import { get } from 'node:http';
        const refused = (e) => /Hawkeye/.test(e.message);
        console.log('RESULT ' + JSON.stringify([
          await fetch('https://refused.example/').then(() => false, refused),
          await new Promise((r) => get('http://refused.example/', () => r(false)).on('error', (e) => r(refused(e)))),
          await fetch('http://127.0.0.1:${port}/').then((x) => x.text()),
        ]));
      `);
      expect(result, output).toEqual([true, true, 'ok']);
      expect(hits).toBe(1);
    } finally {
      server.close();
    }
    const storage = new Storage(join(box.project, '.hawkeye', 'traces.db'));
    const sessions = storage.listSessions();
    const events = storage.getEvents(sessions.ok ? sessions.value[0]!.id : '');
    storage.close();
    const blocks = events.ok ? events.value.filter((e) => e.type === 'guardrail_block') : [];
    expect(blocks).toHaveLength(2);
    expect(JSON.parse(blocks[0]!.data)).toMatchObject({ prevented: true });
  });
});
