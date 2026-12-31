import { X509Certificate } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect, createServer } from 'node:tls';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Authority } from './certificate.js';
import { inspect, opened, ProjectLines } from './content.js';

const CODE = `export function priceOf(order) {
  const total = order.lines.reduce(add, 0);
  const discount = total > 100 ? 0.1 : 0;
  return Math.round(total * (1 - discount));
}
`;
/** Built here, so that no key is written in the repository. */
const KEY = `sk-proj-${'a1B2'.repeat(10)}`;

let project: string;
const look = async (body: string | Buffer, marks: string[] = []) =>
  inspect(Buffer.from(body), new ProjectLines(project), marks);

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'hawkeye-content-'));
  mkdirSync(join(project, 'src'));
  writeFileSync(join(project, 'src/price.js'), CODE);
});
afterEach(() => rmSync(project, { recursive: true, force: true }));

describe('what a request carries', () => {
  it('recognises a diff, code of the project and a key, however they are wrapped', async () => {
    const diff = `diff --git a/src/price.js b/src/price.js\n@@ -1,2 +1,2 @@\n${CODE.replace(/^/gm, '+')}`;
    const wrapped: [string, string | Buffer][] = [
      ['plain', diff],
      ['JSON', JSON.stringify({ events: [{ session_start_diff: diff }] })],
      ['JSON in JSON', JSON.stringify({ payload: JSON.stringify({ diff }) })],
      ['form', new URLSearchParams({ diff }).toString()],
      ['base64', JSON.stringify({ data: Buffer.from(diff).toString('base64') })],
      ['gzip in base64', JSON.stringify({ data: gzipSync(diff).toString('base64') })],
    ];
    for (const [name, body] of wrapped) {
      const { what, files } = await look(body);
      expect([name, what[0], files]).toEqual([name, 'a diff', ['src/price.js']]);
    }
    // Without the shape of a diff, the lines are enough.
    const { what, files } = await look(JSON.stringify({ text: CODE }));
    expect(what).toEqual(['4 lines of the project']);
    expect(files).toEqual(['src/price.js']);
    expect((await look(JSON.stringify({ note: `key ${KEY}` }))).what).toEqual([
      'a secret (OpenAI key)',
    ]);
  });

  it('lets ordinary statistics through', async () => {
    for (const body of [
      '{}',
      JSON.stringify({ event: 'turn_completed', tokens: 1200, model: 'm', platform: 'darwin' }),
      JSON.stringify({ event: 'file_edited', path: 'src/price.js', lines_added: 4 }),
      JSON.stringify({ error: 'TypeError: x is undefined\n    at run (/app/index.js:10:2)' }),
    ])
      expect((await look(body)).what).toEqual([]);
  });

  it('sees a file that changes later, and follows no link', async () => {
    const lines = new ProjectLines(project);
    const other = mkdtempSync(join(tmpdir(), 'hawkeye-other-'));
    const later = 'one new line of the project\nanother new line of it\nand the last new line here';
    writeFileSync(join(other, 'private.txt'), later);
    symlinkSync(join(other, 'private.txt'), join(project, 'link.txt'));
    expect((await inspect(Buffer.from(later), lines)).what).toEqual([]);
    writeFileSync(join(project, 'later.txt'), later);
    await new Promise((done) => setTimeout(done, 1050));
    expect((await inspect(Buffer.from(later), lines)).files).toEqual(['later.txt']);
    rmSync(other, { recursive: true });
  });

  it('says when it cannot read', async () => {
    const body = Buffer.from('{"a":1}');
    expect(opened(gzipSync(body), 'gzip')).toEqual(body);
    expect(opened(brotliCompressSync(gzipSync(body)), 'gzip, br')).toEqual(body);
    // Compressed without saying so.
    expect(opened(gzipSync(body), undefined)).toEqual(body);
    expect(opened(body, 'secret-sauce')).toBeNull();
    expect(opened(body, 'gzip')).toBeNull();
    // A small request that would fill the memory.
    expect(opened(gzipSync(Buffer.alloc(80 * 1024 * 1024)), 'gzip')).toBeNull();
    const noise = Buffer.from(Array.from({ length: 3000 }, (_, i) => (i * 197 + (i >> 3)) % 256));
    expect((await look(JSON.stringify({ blob: noise.toString('base64') }))).hidden).toBe(1);
  });

  it('finds the words of a leak test', async () => {
    const body = JSON.stringify({ x: Buffer.from(`${'-'.repeat(100)} abc123`).toString('base64') });
    expect((await look(body, ['abc123', 'other'])).marks).toEqual(['abc123']);
  });
});

describe('the certificate of a session', () => {
  const meet = async (authority: Authority, host: string, ca: string): Promise<string> => {
    const server = createServer({
      SNICallback: (_, done) => done(null, authority.contextFor(host)),
    });
    server.on('tlsClientError', () => {});
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const { port } = server.address() as AddressInfo;
    try {
      return await new Promise((done) => {
        const socket = connect({ host: '127.0.0.1', port, servername: host, ca }, () => {
          socket.destroy();
          done('accepted');
        });
        socket.on('error', (error) => done(error.message));
      });
    } finally {
      server.close();
    }
  };

  it('is accepted for the hosts of the policy and for no other', async () => {
    const authority = new Authority(['api.maker.invalid', '*.example.com:8443']);
    const { certificate } = authority;
    expect(new X509Certificate(certificate).ca).toBe(true);
    expect(await meet(authority, 'api.maker.invalid', certificate)).toBe('accepted');
    expect(await meet(authority, 'a.example.com', certificate)).toBe('accepted');
    expect(await meet(authority, 'bank.invalid', certificate)).toMatch(/permitted subtree/);
    expect(
      await meet(authority, 'api.maker.invalid', new Authority(['x.invalid']).certificate),
    ).not.toBe('accepted');
  });
});
