#!/usr/bin/env node
/* global console, process */

const [major, minor] = process.versions.node.split('.').map(Number);

if (major > 22 || (major === 22 && minor >= 12)) {
  process.exit(0);
}

console.error(
  [
    'Hawkeye requires Node.js 22.12 or newer.',
    `Current Node.js version: ${process.version}.`,
    'Upgrade Node before installing, building, or testing Hawkeye.',
  ].join('\n'),
);

process.exit(1);
