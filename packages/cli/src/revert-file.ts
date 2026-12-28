/** Undoes one recorded file change, for the command, the terminal menu and the dashboard. */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import type { Storage } from '@mklamine/hawkeye-core';

export type Reverted =
  | { ok: true; path: string; method: 'reverse-edit' | 'git-checkout' }
  | { ok: false; path?: string; error: string; reason: 'missing' | 'outside' | 'failed' };

/** Follows links. A deleted file belongs to the folder it was in. */
function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(real(parent), path.slice(parent.length));
  }
}

/** The path and the contents were chosen by an agent: neither is trusted. */
export function revertEvent(
  storage: Storage,
  eventId: string,
  project: string,
  before?: (path: string) => void,
): Reverted {
  const found = storage.getEventById(eventId);
  if (!found.ok || !found.value) return { ok: false, error: 'Event not found', reason: 'missing' };
  const data = JSON.parse(String(found.value.data || '{}')) as Record<string, unknown>;
  if (typeof data.path !== 'string' || !data.path)
    return { ok: false, error: 'This event has no file', reason: 'missing' };

  const path = resolve(project, data.path);
  if (!real(path).startsWith(real(project) + sep))
    return { ok: false, path, error: 'This file is outside the project', reason: 'outside' };
  before?.(path);

  const { contentBefore, contentAfter } = data;
  if (typeof contentBefore === 'string' && typeof contentAfter === 'string' && existsSync(path)) {
    try {
      const current = readFileSync(path, 'utf8');
      if (contentAfter && current.includes(contentAfter)) {
        // A function, because `$&` has a meaning in a replacement text.
        writeFileSync(
          path,
          current.replace(contentAfter, () => contentBefore),
        );
        return { ok: true, path, method: 'reverse-edit' };
      }
    } catch {
      // git may still have it.
    }
  }

  try {
    // No shell: a file can be called `$(command)`.
    execFileSync('git', ['checkout', 'HEAD', '--', `:(literal)${path}`], {
      cwd: project,
      stdio: 'pipe',
    });
    return { ok: true, path, method: 'git-checkout' };
  } catch (error) {
    const detail = String((error as { stderr?: Buffer }).stderr ?? error).trim();
    return { ok: false, path, error: `git could not restore it: ${detail}`, reason: 'failed' };
  }
}
