/**
 * The part of the proof that needs the disk, and the question a person reads.
 *
 * The engine proved from the text that a script deletes one thing and only names a sensitive one.
 * A link can still make both the same place, so every path must be its own real path.
 */

import { lstatSync, realpathSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  canonical,
  overlap,
  redact,
  type GovernedApproval,
  type NamedDeletion,
} from '@mklamine/hawkeye-core/protection';

/** Longer than that, a person would not see the whole command. Same limit as the store. */
const SHOWN = 2000;

function exists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

/** Fails for a link anywhere in the path, a wrong case, and a link that leads nowhere. */
const isItself = (path: string): boolean => canonical(realpathSync.native(path)) === path;

/** True only when nothing is left to doubt. Any error is a doubt. */
export function safeOnDisk(
  { named, deletes, writes }: NamedDeletion,
  command: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  // Node would load other code first.
  if (env.NODE_OPTIONS) return false;
  // The person has to see the exact command: nothing cut, masked or invisible.
  if (command.length > SHOWN || redact(command) !== command) return false;
  if (/(?![\n\t])[\p{Cc}\p{Cf}]/u.test(command)) return false;
  try {
    if (!deletes.every(isItself)) return false;
    for (const path of writes) {
      let parent = path;
      while (!exists(parent)) parent = dirname(parent);
      if (!isItself(parent)) return false;
    }
    const places = named.flatMap((path) =>
      exists(path) ? [path, canonical(realpathSync.native(path))] : [path],
    );
    return ![...deletes, ...writes].some((path) => places.some((place) => overlap(path, place)));
  } catch {
    return false;
  }
}

/** What a person reads before answering. */
export function question({ named, deletes, writes }: NamedDeletion): {
  reason: string;
  detail: GovernedApproval;
} {
  const why =
    'The script deletes something and also names a sensitive path. Read as text, both look alike. ' +
    'The deletion is written in full and is somewhere else, but only you know if it is wanted.';
  return {
    reason: `Really deletes ${deletes.join(', ')}. Names ${named.join(', ')} without deleting it. ${why}`,
    detail: {
      effect: 'destructive',
      environment: 'local files',
      facts: {},
      resources: deletes,
      preview: [
        `Sensitive path named: ${named.join(', ')}`,
        `Really deleted:       ${deletes.join(', ')}`,
        ...(writes.length > 0 ? [`Also written:         ${writes.join(', ')}`] : []),
        `Why Hawkeye asks:     ${why}`,
      ].join('\n'),
      intent: null,
      people: 1,
      onceOnly: true,
      confirm: null,
      retry: true,
    },
  };
}
