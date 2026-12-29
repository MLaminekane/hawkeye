import { generateKeyPairSync } from 'node:crypto';
import { expect, it } from 'vitest';
import { publicKeyText, verifyJournal, writeJournal } from './index.js';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const header = { created: '2026-12-28', machine: 'm', source: { ok: true, problem: null } };
const file = writeJournal(
  [{ seq: 1, action: 'a' }, { seq: 2, action: 'b' }, { seq: 3 }],
  header,
  privateKey,
);
const lines = file.trim().split('\n');

it('verifies', () => {
  expect(verifyJournal(file, publicKeyText(publicKey))).toMatchObject({ ok: true, entries: 3 });
  expect(verifyJournal(writeJournal([], header, privateKey)).ok).toBe(true);
});

it('detects a change, a missing line, a cut and another key', () => {
  expect(verifyJournal(file.replace('"b"', '"c"'))).toMatchObject({ ok: false });
  expect(verifyJournal([lines[0], lines[1], lines[3], lines[4]].join('\n')).ok).toBe(false);
  expect(verifyJournal(lines.slice(0, 4).join('\n')).ok).toBe(false);
  expect(verifyJournal(lines.slice(0, 1).join('\n')).ok).toBe(false);
  const other = generateKeyPairSync('ed25519').publicKey;
  expect(verifyJournal(file, publicKeyText(other)).problem).toContain('another key');
  expect(verifyJournal('hello').ok).toBe(false);
});

it('detects a file written again with another key', () => {
  const forged = writeJournal([{ seq: 1 }], header, generateKeyPairSync('ed25519').privateKey);
  expect(verifyJournal(forged).ok).toBe(true);
  expect(verifyJournal(forged, publicKeyText(publicKey)).ok).toBe(false);
});
