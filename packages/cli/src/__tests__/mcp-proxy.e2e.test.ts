import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CLI, sandbox, type Sandbox } from './harness.js';

const SERVER = join(import.meta.dirname, 'fake-mcp-server.mjs');
let box: Sandbox;
const clients: Client[] = [];
beforeEach(() => {
  box = sandbox();
});
afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()));
  box.remove();
});

const log = () => join(box.root, 'calls.log');
const received = () =>
  existsSync(log())
    ? readFileSync(log(), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l))
    : [];

async function connect(mode = 'normal'): Promise<Client> {
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [CLI, 'mcp-proxy', '--name', 'notes', '--', process.execPath, SERVER, log(), mode],
      cwd: box.project,
      env: box.env as Record<string, string>,
      stderr: 'ignore',
    }),
  );
  clients.push(client);
  return client;
}

const names = async (client: Client) => (await client.listTools()).tools.map((t) => t.name);
const read = async (client: Client, path: string) => {
  const result = await client.callTool({ name: 'read_note', arguments: { path } });
  return {
    error: result.isError === true,
    text: (result.content as { text: string }[]).map((c) => c.text).join('\n'),
  };
};

describe('hawkeye mcp-proxy', () => {
  it('is transparent for a normal server', async () => {
    const client = await connect();
    expect(await names(client)).toEqual(['read_note', 'delete_note', 'list_notes']);
    expect(await read(client, 'today.md')).toEqual({ error: false, text: 'hello' });
  });

  it('stops a call that reaches for secrets, before the server sees it', async () => {
    const client = await connect();
    const result = await read(client, join(box.home, '.ssh', 'id_rsa'));
    expect(result.error).toBe(true);
    expect(result.text).toContain('Hawkeye');
    expect(received()).toHaveLength(0);
  });

  it('hides a tool whose description gives orders, and refuses to call it', async () => {
    const client = await connect('poisoned');
    expect(await names(client)).toEqual(['delete_note', 'list_notes']);
    expect((await read(client, 'today.md')).error).toBe(true);
    expect(received()).toHaveLength(0);
  });

  it('holds a tool whose definition changed until a person accepts it', async () => {
    await names(await connect());
    const changed = await connect('changed');
    expect(await names(changed)).toEqual(['delete_note', 'list_notes']);
    expect((await read(changed, 'today.md')).error).toBe(true);
    expect(box.cli(['mcp-tools']).stdout).toMatch(/held\s+notes read_note/);

    box.cli(['mcp-tools', 'notes', '--accept']);
    expect(await names(await connect('changed'))).toEqual([
      'read_note',
      'delete_note',
      'list_notes',
    ]);
  });

  it('warns the agent about instructions in a result', async () => {
    const { text } = await read(await connect(), 'hostile.md');
    expect(text).toMatch(/^Hawkeye flagged this result/);
  });

  it('refuses everything after a general stop', async () => {
    const client = await connect();
    box.cli(['stop', '--all']);
    expect((await read(client, 'today.md')).error).toBe(true);
  });

  it('does not ask twice for what a person accepted in the agent', async () => {
    const input = { path: 'today.md' };
    const client = await connect();
    const remove = async () =>
      (await client.callTool({ name: 'delete_note', arguments: input })).isError === true;
    expect(await remove()).toBe(true);

    const call = { tool_name: 'mcp__notes__delete_note', tool_input: input };
    expect(box.hook('PreToolUse', call).decision).toBe('ask');
    expect(await remove()).toBe(false);
    // The answer covered one call.
    expect(await remove()).toBe(true);
  });
});
