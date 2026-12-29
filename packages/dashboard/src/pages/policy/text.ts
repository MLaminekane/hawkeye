/** Text of a policy: what changed between two of them, and a rule made from an event. */

import type { AuditEntry, GovernorData, GovernorDecision } from '../../api';
import type { Tone } from '../../components/ui';

export interface DiffLine {
  kind: 'same' | 'added' | 'removed';
  text: string;
}

const lines = (text: string): string[] => (text === '' ? [] : text.replace(/\n$/, '').split('\n'));

/** Longest common part, line by line. A policy is short: no need for anything smarter. */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = lines(before);
  const b = lines(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (
    end < a.length - start &&
    end < b.length - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  )
    end++;
  const left = a.slice(start, a.length - end);
  const right = b.slice(start, b.length - end);
  const same = (text: string): DiffLine => ({ kind: 'same', text });
  const middle: DiffLine[] = [];
  if (left.length * right.length > 4_000_000)
    // Two files with nothing in common: say that everything changed.
    middle.push(
      ...left.map((text): DiffLine => ({ kind: 'removed', text })),
      ...right.map((text): DiffLine => ({ kind: 'added', text })),
    );
  else {
    const size = Array.from({ length: left.length + 1 }, () =>
      new Array<number>(right.length + 1).fill(0),
    );
    for (let i = left.length - 1; i >= 0; i--)
      for (let j = right.length - 1; j >= 0; j--)
        size[i]![j] =
          left[i] === right[j]
            ? size[i + 1]![j + 1]! + 1
            : Math.max(size[i + 1]![j]!, size[i]![j + 1]!);
    let i = 0;
    let j = 0;
    while (i < left.length || j < right.length)
      if (i < left.length && j < right.length && left[i] === right[j]) {
        middle.push(same(left[i]!));
        i++;
        j++;
      } else if (j >= right.length || (i < left.length && size[i + 1]![j]! >= size[i]![j + 1]!))
        middle.push({ kind: 'removed', text: left[i++]! });
      else middle.push({ kind: 'added', text: right[j++]! });
  }
  return [...a.slice(0, start).map(same), ...middle, ...(end > 0 ? a.slice(-end).map(same) : [])];
}

/** Only what changed, with a few lines around it. `null` stands for lines left out. */
export function hunks(diff: DiffLine[], around = 2): (DiffLine | null)[] {
  const near = diff.map((_, i) =>
    diff.slice(Math.max(0, i - around), i + around + 1).some((line) => line.kind !== 'same'),
  );
  const out: (DiffLine | null)[] = [];
  diff.forEach((line, i) => {
    if (near[i]) out.push(line);
    else if (out.at(-1) !== null) out.push(null);
  });
  return out;
}

/** JSON strings are valid YAML: nothing in a resource name can add another key. */
const quoted = (value: string): string => JSON.stringify(value);
const listed = (values: string[]): string => `[${values.map(quoted).join(', ')}]`;

/** A rule that would refuse this event. A person edits it before it goes anywhere. */
export function ruleFrom(entry: Pick<AuditEntry, 'seq' | 'tool' | 'detail'>): string | null {
  const effect = entry.detail?.effect;
  if (typeof effect !== 'string' || !entry.tool) return null;
  const { environment, resources } = entry.detail as {
    environment?: unknown;
    resources?: unknown;
  };
  const names = Array.isArray(resources)
    ? resources.filter((r): r is string => typeof r === 'string').slice(0, 10)
    : [];
  return [
    `  - name: ${quoted(`from entry ${entry.seq}`)}`,
    `    tools: ${listed([entry.tool])}`,
    `    effects: ${listed([effect])}`,
    ...(typeof environment === 'string' && environment
      ? [`    environments: ${listed([environment])}`]
      : []),
    ...(names.length > 0 ? [`    resources: ${listed(names)}`] : []),
    '    decision: deny',
  ].join('\n');
}

/** Puts a rule first in the list: the first one that matches wins. */
export function withRule(source: string, rule: string): string {
  if (/^rules:[ \t]*(#.*)?$/m.test(source))
    return source.replace(/^(rules:[ \t]*(#.*)?)$/m, (line) => `${line}\n${rule}`);
  if (/^rules:[ \t]*\[\s*\][ \t]*$/m.test(source))
    return source.replace(/^rules:[ \t]*\[\s*\][ \t]*$/m, () => `rules:\n${rule}`);
  // A list written another way: the person places it.
  if (/^rules:/m.test(source))
    return `${source.replace(/\n?$/, '\n')}\n# Add to the rules:\n${rule.replace(/^/gm, '# ')}\n`;
  return `${source.replace(/\n?$/, '\n')}\nrules:\n${rule}\n`;
}

export const DECISIONS: Record<GovernorDecision, { tone: Tone; label: string }> = {
  allow: { tone: 'good', label: 'Goes through' },
  approve: { tone: 'warn', label: 'A person decides' },
  deny: { tone: 'bad', label: 'Refused' },
};

/**
 * The same decision while nobody enforces it. "A person decides" would be false: the command runs.
 */
const OBSERVED: typeof DECISIONS = {
  allow: { tone: 'neutral', label: 'Runs' },
  approve: { tone: 'neutral', label: 'Runs. Would ask a person' },
  deny: { tone: 'neutral', label: 'Runs. Would be refused' },
};

export const wording = (enforced: boolean): typeof DECISIONS => (enforced ? DECISIONS : OBSERVED);

/** One decision for each environment, also when the policy writes a single one. */
export function decisionTable({
  defaults,
  environments,
}: Pick<GovernorData, 'defaults' | 'environments'>): {
  effect: string;
  decisions: GovernorDecision[];
}[] {
  const places = Object.keys(environments);
  return Object.entries(defaults).map(([effect, value]) => ({
    effect,
    decisions: places.map((place) =>
      typeof value === 'string' ? value : (value[place] ?? 'approve'),
    ),
  }));
}
