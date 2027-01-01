/** Puts the state of the machine into words that need no security training. No React here. */

import type { AppTraffic, MachineData, Severity, Verdict } from '../../api';
import type { Tone } from '../../components/ui';
import { count, moment } from '../../protection';

export const SEVERITY: Record<Severity, { tone: Tone; label: string }> = {
  critical: { tone: 'bad', label: 'Look now' },
  high: { tone: 'bad', label: 'Look today' },
  medium: { tone: 'warn', label: 'To check' },
  low: { tone: 'neutral', label: 'For information' },
};

export const VERDICT: Record<Verdict, { tone: Tone; label: string }> = {
  suspicious: { tone: 'bad', label: 'Suspicious' },
  look: { tone: 'warn', label: 'To check' },
  unsigned: { tone: 'neutral', label: 'Maker not identified' },
  fine: { tone: 'good', label: 'Maker identified' },
};

export const SOURCE: Record<'ok' | 'limited' | 'off' | 'failed', { tone: Tone; label: string }> = {
  ok: { tone: 'good', label: 'Read' },
  limited: { tone: 'warn', label: 'Partly read' },
  off: { tone: 'neutral', label: 'Nothing to read' },
  failed: { tone: 'bad', label: 'Not read' },
};

export const SOURCE_NAMES: Record<string, string> = {
  processes: 'Running programs',
  connections: 'Connections',
  startup: 'What starts by itself',
  logins: 'Logins from outside',
  web: 'Visitors of your website',
  apps: 'What applications contact',
  code: 'What applications contain',
};

type Contact = AppTraffic['trackers'][number];

export const PURPOSE: Record<Contact['purpose'], string> = {
  fraud: 'Fraud detection',
  analytics: 'Statistics',
  replay: 'Screen recording',
  ads: 'Advertising',
  errors: 'Crash reports',
};

export const SENT: Record<Contact['sent'][number], string> = {
  title: 'the title of a page or conversation',
  address: 'the address of a conversation',
  email: 'an e-mail address',
};

/** What is known about the data. An empty cache is not a proof that nothing was sent. */
export const sentLine = ({ sent, requests }: Contact): string =>
  sent.length > 0
    ? `Received ${sent.map((kind) => SENT[kind]).join(' and ')}`
    : requests > 0
      ? `Nothing personal recognised in ${count(requests, 'kept request')}`
      : 'What was sent is not known';

/** One sentence for somebody who only wants to know if there is something to do. */
export function summary(machine: MachineData): { tone: Tone; label: string; text: string } {
  const open = machine.incidents.filter((i) => i.status === 'open');
  const urgent = open.filter((i) => i.severity === 'critical' || i.severity === 'high').length;
  const failed = (machine.sources ?? []).filter((s) => s.state === 'failed');
  if (urgent > 0)
    return {
      tone: 'bad',
      label: 'Something to look at',
      text: `${count(urgent, 'thing')} on this machine ${urgent === 1 ? 'looks' : 'look'} wrong. Each one is explained below, with what to do.`,
    };
  if (!machine.findings || !machine.sources)
    return {
      tone: 'neutral',
      label: 'Not checked',
      text: 'Nobody looked at the programs of this machine yet. “Look now” takes about ten seconds and changes nothing.',
    };
  if (failed.length > 0)
    return {
      tone: 'warn',
      label: 'Checked in part',
      text: `Nothing suspicious in what could be read. ${failed.map((s) => SOURCE_NAMES[s.id] ?? s.id).join(', ')}: could not be read.`,
    };
  const answered = [...machine.findings.programs, ...machine.findings.agents].filter(
    (p) => p.verdict === 'suspicious',
  ).length;
  if (answered > 0)
    return {
      tone: 'neutral',
      label: 'Nothing new',
      text: `${count(answered, 'suspicious program')} already ${answered === 1 ? 'has' : 'have'} your answer, and ${answered === 1 ? 'was' : 'were'} still there at the last look.`,
    };
  const small = open.filter((i) => i.severity === 'medium').length;
  return small > 0
    ? {
        tone: 'warn',
        label: 'Nothing urgent',
        text: `${count(small, 'thing')} to check when you have time.`,
      }
    : {
        tone: 'good',
        label: 'Nothing suspicious found',
        text: `${count(machine.findings.programs.length, 'program')} read ${moment(machine.findings.time)}. This does not prove that there is nothing: see what is not seen below.`,
      };
}

export function watchLine({ watch }: MachineData): string {
  if (!watch.first) return 'Nobody watches this machine: it is only read when you ask.';
  if (!watch.running)
    return `Nobody watches since ${moment(watch.last!)}. What happens now and ends before the next look is not seen.`;
  const share = Math.floor((watch.watched ?? 1) * 100);
  return `Watched all the time. ${share}% of the time since ${moment(watch.since!)}, not counting when the computer slept.`;
}

/** Who asked for this agent: from the application a person opened down to the agent. */
export const startedBy = (chain: string[]): string =>
  chain.length === 0 ? 'A program that ended' : [...chain].reverse().join(' → ');
