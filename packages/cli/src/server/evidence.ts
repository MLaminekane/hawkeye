/** Results of the tests and of the attacks for one version, written by `scripts/evidence.mjs`. */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { version } from '../guard.js';

export interface AttackList {
  attacks: { total: number; stopped: number };
  benign: { total: number; stopped: number };
  injections: { total: number; flagged: number };
  benignOutputs: { total: number; flagged: number };
  missed: string[];
  falsePositives: string[];
  latencyMs: { calls: number; p50: number; p95: number; max: number };
}

export interface Evidence {
  date: string;
  version: string;
  commit: string;
  modified: number;
  platform: string;
  tests: { passed: number; failed: number; skipped: number };
  lists: { known: AttackList; heldOut: AttackList };
  intrusion: {
    id: number | string;
    name: string;
    expected: string;
    verdict: string;
    problem: string | null;
    detected?: number | null;
    total?: number;
    evidence?: string;
    why?: string;
    actions?: { text: string; command?: string; page?: string; uses?: string }[];
    note?: string;
  }[];
  /** The version that runs now, when the numbers are about another one. */
  runs: string | null;
}

const FILE = join(import.meta.dirname, '..', '..', 'evidence.json');

/** `null` when there is none: a screen without proof says so. */
export function readEvidence(file = FILE): Evidence | null {
  try {
    const found = JSON.parse(readFileSync(file, 'utf8')) as Omit<Evidence, 'runs'>;
    return { ...found, runs: found.version === version ? null : version };
  } catch {
    return null;
  }
}
