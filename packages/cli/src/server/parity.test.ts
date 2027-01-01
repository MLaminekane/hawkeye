import type { Command } from 'commander';
import { describe, expect, it } from 'vitest';
import { createProgram } from '../program.js';
import { NEEDS_CODE } from './manage-api.js';
import { PLACES } from './parity.js';

/** Every command a person can type. A group counts when it does something by itself. */
function typed(command: Command, path: string[] = []): string[] {
  const inside = command.commands.flatMap((child) => typed(child, [...path, child.name()]));
  // commander keeps the action of a command in a private field, and has no public way to ask.
  const acts = (command as unknown as { _actionHandler: unknown })._actionHandler !== null;
  return [...(acts && path.length > 0 ? [path.join(' ')] : []), ...inside];
}

describe('the dashboard and the terminal', () => {
  const commands = typed(createProgram('test'));

  it('gives every command a place, or says why it has none', () => {
    const known = PLACES.map((p) => p.command);
    expect(commands.filter((c) => !known.includes(c))).toEqual([]);
    expect(known.filter((c) => !commands.includes(c))).toEqual([]);
    expect(new Set(known).size).toBe(known.length);
    for (const place of PLACES) expect(Boolean(place.page), place.command).toBe(!place.why);
  });

  it('asks for a code each time the protection goes down', () => {
    for (const name of ['hooks/remove', 'work/start', 'trust', 'approvers/add', 'access/token'])
      expect(NEEDS_CODE.has(name)).toBe(true);
  });
});
