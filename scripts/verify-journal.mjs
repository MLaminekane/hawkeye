#!/usr/bin/env node
/**
 * Verifies a file made by `hawkeye journal export`, without Hawkeye: this script only uses Node.
 *
 *   node scripts/verify-journal.mjs <file> [public key]
 *
 * Format: one JSON object by line. The first one holds the public key. Each following line has
 * `previous`, the SHA-256 of the line before it. The last one signs the whole with Ed25519.
 */

import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';

const [file, expected] = process.argv.slice(2);
const stop = (text) => {
  console.error(`Not valid: ${text}`);
  process.exit(1);
};
if (!file) stop('usage: verify-journal.mjs <file> [public key]');

const sha = (text) => createHash('sha256').update(text).digest('hex');
const lines = readFileSync(file, 'utf8').trim().split('\n');
if (lines.length < 2) stop('the file is too short');

const header = JSON.parse(lines[0]);
if (expected && header.key !== expected) stop('signed by another key');
for (let i = 1; i < lines.length; i++) {
  const line = JSON.parse(lines[i]);
  if ((line.previous ?? line.end?.previous) !== sha(lines[i - 1])) stop(`line ${i} was changed`);
}
const { end, signature } = JSON.parse(lines.at(-1));
if (!end || end.entries !== lines.length - 2) stop('entries are missing');
const key = createPublicKey({
  key: Buffer.from(header.key, 'base64'),
  type: 'spki',
  format: 'der',
});
// Names in alphabetical order, as when it was signed.
const signed = JSON.stringify({ entries: end.entries, previous: end.previous });
if (!verify(null, Buffer.from(signed), key, Buffer.from(signature, 'base64')))
  stop('bad signature');

console.log(`Valid: ${end.entries} entries, written ${header.created} on ${header.machine}`);
if (!expected)
  console.log('Without the public key as second argument, this does not prove who wrote it.');
if (!header.source.ok) stop(`the log was already altered when exported: ${header.source.problem}`);
