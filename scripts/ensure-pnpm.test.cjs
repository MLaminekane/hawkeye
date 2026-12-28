/* global __dirname, process */

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { chmodSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');

const script = join(__dirname, 'ensure-pnpm.cjs');
const { packageManager } = require('../package.json');

/** Runs the check with a PATH that holds only the given pnpm, or none. */
function check(version) {
  const bin = mkdtempSync(join(tmpdir(), 'hawkeye-pnpm-'));
  try {
    if (version) {
      writeFileSync(join(bin, 'pnpm'), `#!/bin/sh\necho ${version}\n`);
      chmodSync(join(bin, 'pnpm'), 0o755);
    }
    return spawnSync(process.execPath, [script], { encoding: 'utf8', env: { PATH: bin } });
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
}

test('the version of package.json passes without a message', () => {
  const result = check(packageManager.split('@')[1]);
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
});

test('another version passes with a warning', () => {
  const result = check('8.0.0');
  assert.equal(result.status, 0);
  assert.match(result.stderr, /found 8\.0\.0/);
});

test('a missing pnpm stops with the way to install it', () => {
  const result = check(null);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /npm install -g pnpm@/);
});
