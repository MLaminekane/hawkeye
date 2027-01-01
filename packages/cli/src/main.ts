#!/usr/bin/env node

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startInteractive } from './interactive.js';
import { createProgram } from './program.js';
import { checkForUpdate } from './update-check.js';

const currentDir = dirname(fileURLToPath(import.meta.url));
const packageJson = JSON.parse(readFileSync(join(currentDir, '..', 'package.json'), 'utf8')) as {
  version?: string;
};
const cliVersion = packageJson.version ?? '0.3.0';

const program = createProgram(cliVersion);

// A typo, or a command that no longer exists, must fail. In a script the menu would hang.
if (process.argv.length > 2) {
  program.parse();
} else if (process.stdin.isTTY) {
  checkForUpdate(cliVersion);
  startInteractive();
} else {
  program.outputHelp();
}
