/** During a freeze, an agent can only run what clearly reads. */

import { parseShell, type ShellCommand, type ShellContext } from '../protection/shell.js';
import { classify, GOVERNED_TOOLS } from './classify.js';

/** Programs that only print, whatever their arguments. Anything missing here is refused. */
const READERS = new Set(
  'ls cat head tail wc grep egrep fgrep rg pwd echo printf true false test [ stat file du df date whoami id uname which type basename dirname realpath readlink cut tr uniq diff cmp jq column ps uptime hostname cd sleep md5 md5sum shasum sha256sum'.split(
    ' ',
  ),
);
const GIT_READS = new Set([
  'status',
  'log',
  'diff',
  'show',
  'blame',
  'rev-parse',
  'ls-files',
  'describe',
  'shortlog',
]);

function reads(command: ShellCommand): boolean {
  const words = command.args.map((a) => a.text);
  if (command.elevated || command.openArgs || command.inFunction) return false;
  if (Object.keys(command.assigns).length > 0 && command.name) return false;
  // `2>&1` and `>/dev/null` write nowhere.
  if (
    command.redirects.some(
      (r) => r.op.includes('>') && !/^(\/dev\/(null|stdout|stderr)|&?\d|&?-)$/.test(r.target.text),
    )
  )
    return false;
  if (command.args.some((a) => a.subs.some((sub) => !reads(sub)))) return false;
  if (command.name === 'git') {
    const verb = words.find((w) => !w.startsWith('-')) ?? '';
    return (
      GIT_READS.has(verb) &&
      words[0] === verb &&
      !words.some((w) => /^(--output|--ext-diff)/.test(w))
    );
  }
  if (GOVERNED_TOOLS.includes(command.name)) return classify(command.name, words).effect === 'read';
  return READERS.has(command.name);
}

export function onlyReads(source: string, context: ShellContext): boolean {
  const { commands, incomplete } = parseShell(source, context);
  return !incomplete && commands.length > 0 && commands.every(reads);
}
