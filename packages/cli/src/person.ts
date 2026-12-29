/** Makes sure that a person, and which one, is in front of the terminal. */

import { userInfo } from 'node:os';
import { createInterface } from 'node:readline';
import type { GuardStore } from '@mklamine/hawkeye-core/protection';
import { approvers, checkCode } from './approvers.js';

export interface PersonOptions {
  /** Name of a registered approver. */
  as?: string;
  /** Code already read. */
  code?: string;
  /** Reads the code from the standard input, for scripts and password managers. */
  codeStdin?: boolean;
}

/** Asks one question. `hidden` shows nothing of the answer. */
export function question(text: string, hidden = false): Promise<string> {
  if (!process.stdin.isTTY)
    return Promise.reject(new Error('This needs a terminal: a person has to answer'));
  return new Promise((resolve, reject) => {
    const reader = createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: true,
    });
    if (hidden) {
      const output = reader as unknown as { _writeToOutput(value: string): void };
      const write = output._writeToOutput.bind(reader);
      output._writeToOutput = (value) => write(value.includes(text) ? text : '');
    }
    reader.on('SIGINT', () => {
      reader.close();
      reject(new Error('Cancelled'));
    });
    reader.question(text, (answer) => {
      reader.close();
      if (hidden) process.stdout.write('\n');
      resolve(answer.trim());
    });
  });
}

async function readCode(name: string, options: PersonOptions): Promise<string> {
  if (options.code !== undefined) return options.code;
  if (!options.codeStdin) return question(`  Code of ${name}: `, true);
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8').trim();
}

/**
 * Name of the person who acts. Once somebody registered a code, a name alone is not enough: an
 * agent on this account could give any name.
 */
export async function identify(store: GuardStore, options: PersonOptions): Promise<string> {
  const known = approvers(store);
  if (known.length === 0) return userInfo().username;
  const name = options.as ?? (known.length === 1 ? known[0]!.name : undefined);
  if (!name)
    throw new Error(`Who are you? Add --as with one of: ${known.map((a) => a.name).join(', ')}`);
  checkCode(store, name, await readCode(name, options));
  return name;
}
