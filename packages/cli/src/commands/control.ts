/** Commands a person uses to decide, stop and check: approve, stop, resume, audit, doctor. */

import { existsSync, statSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import chalk from 'chalk';
import { Command, Option } from 'commander';
import {
  GuardStore,
  toOcsf,
  toOtlpLogs,
  type ApprovalRequest,
  type ApprovalScope,
  type AuditEntry,
  type ExportFormat,
} from '@mklamine/hawkeye-core/protection';
import { findProject, Guard, loadGuardConfig, version } from '../guard.js';
import { answerProblem, approverNames } from '../governor/approvers.js';
import { acceptOffer, GRANT_DAYS, grants, offerOf, takeBack } from '../grants.js';
import { identify, question, type PersonOptions } from '../governor/person.js';
import { activePolicy } from '../governor/policy-store.js';
import { installedShims, realBinary } from '../governor/shims.js';
import { hookProblem } from '../hook-check.js';
import { hookStates } from '../hook-config.js';
import { readSessions } from '../hook/sessions.js';
import { monitorAlive, noticeProblem } from '../monitor.js';
import { teamState } from '../team/member.js';

export const person = (): string => userInfo().username;

/**
 * Approving, resuming or trusting belongs to a person. The hook already refuses these commands to
 * an agent; this stops one that found another way to start a shell.
 */
export function refuseInsideAgent(): void {
  const { CLAUDECODE, CODEX_SANDBOX, CODEX_THREAD_ID, HAWKEYE_RECORD_POLICY } = process.env;
  if (!CLAUDECODE && !CODEX_SANDBOX && !CODEX_THREAD_ID && !HAWKEYE_RECORD_POLICY) return;
  console.error(chalk.red('  Run this in your own terminal: an agent cannot decide for you.'));
  process.exit(1);
}

function withStore<T>(use: (store: GuardStore) => T): T {
  const store = new GuardStore();
  try {
    return use(store);
  } finally {
    store.close();
  }
}

const day = (iso: string): string => iso.slice(0, 16).replace('T', ' ');

/** Shows control characters instead of sending them to the terminal: the text comes from an agent. */
export const printable = (value: string | null | undefined): string =>
  // eslint-disable-next-line no-control-regex
  (value ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, (c) =>
    c === '\n' ? '⏎ ' : `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );

// ── approve ──

export const approveCommand = new Command('approve')
  .description('list the actions waiting for you, or decide on one')
  .argument('[id]', 'request to decide')
  .option('--session', 'allow this exact action until the end of the session')
  .option('--always', 'allow this exact action in this project from now on')
  .option('--project', 'settle its cause in this project, for a time: see what the list offers')
  .option('--days <n>', 'with --project, how long', String(GRANT_DAYS))
  .option('--deny', 'refuse it')
  .option('--revoke', 'take back an approval')
  .option('--granted', 'list the approvals still in force')
  .option('--json', 'print JSON')
  .option('--as <name>', 'your name, when approvers are registered')
  .option('--code-stdin', 'read your code from the standard input')
  .option('--confirm <word>', 'type the target again, for a dangerous action')
  .action(
    async (
      id: string | undefined,
      options: Record<
        'session' | 'always' | 'project' | 'deny' | 'revoke' | 'granted' | 'json',
        boolean
      > &
        PersonOptions & { confirm?: string; days: string },
    ) => {
      if (!id) {
        const { list, causes } = withStore((store) => ({
          list: (options.granted
            ? store.approvals('approved').filter((a) => a.scope !== 'once')
            : store.approvals('pending')
          ).map((item) => ({ ...item, offers: offerOf(store, item.id) })),
          causes: options.granted ? grants(store) : [],
        }));
        if (options.json)
          return console.log(
            JSON.stringify(options.granted ? [...list, ...causes] : list, null, 2),
          );
        for (const g of causes) {
          console.log('');
          console.log(
            `  ${chalk.bold(g.id)}  ${g.kind === 'text' ? 'harmless text' : 'may send to'}  ${chalk.dim(`${g.by}, until ${g.until.slice(0, 10)}`)}`,
          );
          console.log(`    ${printable(g.label)}`);
          console.log(`    ${chalk.dim(g.project)}`);
        }
        if (list.length === 0 && causes.length > 0) return;
        if (list.length === 0)
          return console.log(
            options.granted ? '  No approval in force.' : '  Nothing waits for your approval.',
          );
        for (const item of list) {
          console.log('');
          console.log(
            `  ${chalk.bold(item.id)}  ${item.agent}  ${chalk.dim(day(item.created))}${item.scope ? `  ${item.scope}` : ''}`,
          );
          console.log(`    ${printable(item.action).slice(0, 500)}`);
          console.log(`    ${chalk.yellow(printable(item.reason))}`);
          console.log(`    ${chalk.dim(item.project)}`);
          if (item.offers.length > 0) {
            const texts = item.offers.filter((o) => o.kind === 'text');
            const hosts = item.offers.filter((o) => o.kind === 'host');
            if (texts.length > 0) console.log('    Is this text harmless in this project?');
            for (const o of texts) console.log(chalk.cyan(`      ${printable(o.label)}`));
            if (hosts.length > 0)
              console.log(`    May this project send to ${hosts.map((o) => o.label).join(', ')}?`);
            console.log(
              chalk.dim(`    If yes, for ${GRANT_DAYS} days: hawkeye approve ${item.id} --project`),
            );
          }
          if (item.votes.length > 0)
            console.log(`    ${item.votes.map((v) => v.by).join(', ')} agreed, one more is needed`);
        }
        console.log('');
        if (!options.granted)
          console.log(
            chalk.dim(
              '  hawkeye approve <id> [--session | --always | --project], or --deny to refuse',
            ),
          );
        return;
      }
      refuseInsideAgent();
      const scope: ApprovalScope = options.always ? 'always' : options.session ? 'session' : 'once';
      if (options.project && !options.deny && !options.revoke) {
        // The person who only copied the command of the agent has to see what they accept.
        if (process.stdin.isTTY) {
          for (const o of withStore((store) => offerOf(store, id)))
            console.log(
              `  ${o.kind === 'text' ? 'Harmless text' : 'May send to'}: ${chalk.cyan(printable(o.label))}`,
            );
          if (!/^(y|yes|o|oui)$/i.test((await question('  Accept this here? [y/N] ')).trim()))
            return console.log('  Nothing was changed.');
        }
        const given = withStore((store) =>
          acceptOffer(store, id, person(), Number(options.days) || GRANT_DAYS),
        );
        if (!given) {
          console.error(
            chalk.red(
              '  This request has no cause to settle, or it is closed. Read the list first.',
            ),
          );
          process.exitCode = 1;
          return;
        }
        for (const g of given)
          console.log(
            `  ${chalk.green('✓')} ${g.kind === 'text' ? 'Harmless here' : 'May send to'}: ${printable(g.label)}`,
          );
        console.log(
          `  Until ${given[0]!.until.slice(0, 10)}. Tell the agent to try again. To take it back: hawkeye approve ${given[0]!.id} --revoke`,
        );
        return;
      }
      const governed = withStore((store) => store.approval(id));
      if (governed?.detail && !options.revoke) return answerGovernor(governed, options, scope);
      const done = withStore((store) =>
        options.revoke
          ? store.revoke(id, person()) || takeBack(store, id, person())
          : store.decide(id, !options.deny, scope, person()),
      );
      if (!done) {
        console.error(chalk.red(`  No such request: ${id}`));
        process.exitCode = 1;
        return;
      }
      if (options.revoke) console.log('  Approval withdrawn.');
      else if (options.deny) console.log('  Refused.');
      else
        console.log(
          scope === 'once'
            ? '  Approved once. Tell the agent to try again within 15 minutes.'
            : `  Approved (${scope}). Tell the agent to try again.`,
        );
    },
  );

/** Shows what the governor knows, checks who answers, and makes them type the target again. */
async function answerGovernor(
  request: ApprovalRequest,
  options: PersonOptions & { deny?: boolean; confirm?: string },
  scope: ApprovalScope,
): Promise<void> {
  const { detail } = request;
  if (!detail) return;
  const store = new GuardStore();
  try {
    if (request.status !== 'pending') throw new Error(`Already ${request.status}`);
    const row = (name: string, value: string): void =>
      console.log(`  ${chalk.dim(name.padEnd(10))} ${value}`);
    console.log('');
    row('Command', chalk.bold(printable(request.action)));
    row('Agent', printable(request.agent));
    row('Effect', chalk.red(detail.effect));
    row(
      'Where',
      `${detail.environment}  ${chalk.dim(
        Object.entries(detail.facts)
          .map(([name, value]) => `${name} ${printable(value)}`)
          .join(', '),
      )}`,
    );
    if (detail.resources.length > 0)
      row('Resources', printable(detail.resources.slice(0, 10).join(', ')));
    row('Why', printable(request.reason));
    row('Declared', detail.intent ? `"${printable(detail.intent)}"` : 'no intent given');
    if (detail.preview)
      row(
        'Preview',
        `\n${detail.preview
          .split('\n')
          .map((l) => `    ${printable(l)}`)
          .join('\n')}`,
      );
    console.log('');

    const elsewhere = options.deny ? null : answerProblem(store, activePolicy(store).policy);
    if (elsewhere) throw new Error(elsewhere);
    const by = await identify(store, options);
    if (!options.deny && detail.confirm) {
      const word =
        options.confirm ?? (await question(`  Type ${printable(detail.confirm)} to allow it: `));
      if (word !== detail.confirm) throw new Error('Not the same word: nothing was approved');
    }
    const done = store.decide(request.id, !options.deny, scope, by);
    if (!done) throw new Error('This request was already decided or has expired');
    if (options.deny) console.log('  Refused.');
    else if (done.status === 'pending')
      console.log(chalk.yellow(`  Noted for ${by}. ${detail.people} different people are needed.`));
    else
      console.log(
        chalk.green(
          detail.retry
            ? '  Approved once. Tell the agent to try again within 15 minutes.'
            : '  Approved. The command starts if the agent still waits.',
        ),
      );
  } catch (error) {
    console.error(chalk.red(`  ${(error as Error).message}`));
    process.exitCode = 1;
  } finally {
    store.close();
  }
}

// ── stop and resume ──

/** Accepts the id of the agent, the id of Hawkeye, or the beginning of either. */
export function findSessionId(project: string, input: string): string {
  const matches = Object.entries(readSessions(project)).filter(
    ([agentId, session]) => agentId.startsWith(input) || session.hawkeyeSessionId.startsWith(input),
  );
  if (matches.length > 1) throw new Error(`${input} matches ${matches.length} sessions`);
  if (matches.length === 1) return matches[0]![0];
  if (input.length < 30) throw new Error(`No active session starts with ${input}`);
  return input;
}

function targetOf(session: string | undefined, all: boolean): string | null {
  if (all) return '*';
  if (session) return findSessionId(findProject(process.cwd()), session);
  return null;
}

export const stopCommand = new Command('stop')
  .description('block every tool call of a session, or of all sessions')
  .argument('[session]', 'session to stop')
  .option('--all', 'stop every session of this machine')
  .option('--reason <text>', 'shown to the agent', 'stopped by a person')
  .action((session: string | undefined, options: { all?: boolean; reason: string }) => {
    try {
      const target = targetOf(session, options.all ?? false);
      if (!target) {
        const active = Object.entries(readSessions(findProject(process.cwd())));
        for (const [id, item] of active)
          console.log(`  ${chalk.bold(id.slice(0, 8))}  ${printable(item.objective).slice(0, 80)}`);
        console.log(chalk.dim('  hawkeye stop <session>, or hawkeye stop --all'));
        process.exitCode = 1;
        return;
      }
      withStore((store) => store.stop(target, options.reason, person()));
      console.log(
        chalk.red(target === '*' ? '  Every session is stopped.' : `  Session ${target} stopped.`),
      );
      console.log(chalk.dim('  A command already running is not interrupted.'));
      console.log(
        chalk.dim(`  To resume: hawkeye resume ${target === '*' ? '--all' : target.slice(0, 8)}`),
      );
    } catch (error) {
      console.error(chalk.red(`  ${(error as Error).message}`));
      process.exitCode = 1;
    }
  });

export const resumeCommand = new Command('resume')
  .description('let a stopped session go on')
  .argument('[session]', 'session to resume')
  .option('--all', 'lift the general stop')
  .action((session: string | undefined, options: { all?: boolean }) => {
    refuseInsideAgent();
    withStore((store) => {
      const stops = store.stops();
      const chosen = stops.filter((s) =>
        options.all ? s.target === '*' : session !== undefined && s.target.startsWith(session),
      );
      if (chosen.length !== 1) {
        console.log(stops.length === 0 ? '  Nothing is stopped.' : '  Stopped:');
        for (const stop of stops)
          console.log(
            `  ${stop.target === '*' ? 'every session (--all)' : stop.target}  ${printable(stop.reason)}  ${chalk.dim(`${stop.by}, ${day(stop.time)}`)}`,
          );
        process.exitCode = 1;
        return;
      }
      store.resume(chosen[0]!.target, person());
      console.log(chalk.green('  Resumed.'));
    });
  });

// ── audit ──

function line(entry: AuditEntry): string {
  const label =
    entry.decision === 'deny'
      ? chalk.red('blocked ')
      : entry.decision === 'ask'
        ? chalk.yellow('asked   ')
        : entry.decision === 'allow'
          ? chalk.green('allowed ')
          : chalk.cyan(entry.kind.padEnd(8));
  return `  ${chalk.dim(day(entry.time))} ${label} ${printable(entry.action).slice(0, 90)}\n${' '.repeat(28)}${chalk.dim(printable(entry.reason).slice(0, 160))}`;
}

/** The log as another tool reads it. */
export function auditText(
  store: GuardStore,
  format: ExportFormat,
  since?: string,
): { text: string; count: number } {
  const all: AuditEntry[] = [];
  for (;;) {
    const page = store.entries({
      ascending: true,
      limit: 10_000,
      ...(since ? { since } : {}),
      ...(all.length > 0 ? { after: all.at(-1)!.seq } : {}),
    });
    all.push(...page);
    if (page.length < 10_000) break;
  }
  const text =
    format === 'otlp'
      ? `${JSON.stringify(toOtlpLogs(all, version))}\n`
      : all.map((e) => JSON.stringify(format === 'ocsf' ? toOcsf(e, version) : e)).join('\n') +
        (all.length > 0 ? '\n' : '');
  return { text, count: all.length };
}

export const auditCommand = new Command('audit')
  .description('read, verify and export the audit log')
  .addCommand(
    new Command('list')
      .description('show the latest entries')
      .option('-n, --limit <n>', 'number of entries', '20')
      .option('--project', 'only this project')
      .option('--json', 'print JSON')
      .action((options: { limit: string; project?: boolean; json?: boolean }) => {
        const entries = withStore((store) =>
          store.entries({
            limit: Number(options.limit) || 20,
            ...(options.project ? { project: findProject(process.cwd()) } : {}),
          }),
        );
        if (options.json) console.log(JSON.stringify(entries, null, 2));
        else if (entries.length === 0) console.log('  The audit log is empty.');
        else for (const entry of entries.reverse()) console.log(line(entry));
      }),
    { isDefault: true },
  )
  .addCommand(
    new Command('verify')
      .description('check that no entry was changed or removed')
      .option('--json', 'print JSON')
      .action(({ json }: { json?: boolean }) => {
        const result = withStore((store) => store.verify());
        if (json) console.log(JSON.stringify(result));
        else if (result.ok) console.log(chalk.green(`  ${result.entries} entries, all intact.`));
        else console.error(chalk.red(`  ${result.problem}`));
        if (!result.ok) process.exitCode = 1;
      }),
  )
  .addCommand(
    new Command('export')
      .description('write the log for another tool')
      .addOption(
        new Option('--format <format>', 'output format')
          .choices(['jsonl', 'ocsf', 'otlp'])
          .default('jsonl'),
      )
      .option('--since <date>', 'only entries after this date')
      .option('-o, --output <file>', 'write to a file')
      .action((options: { format: ExportFormat; since?: string; output?: string }) => {
        const since = options.since ? new Date(options.since) : null;
        if (since && Number.isNaN(since.getTime())) {
          console.error(chalk.red(`  Not a date: ${options.since}`));
          process.exitCode = 1;
          return;
        }
        const { text, count } = withStore((store) =>
          auditText(store, options.format, since?.toISOString()),
        );
        if (options.output) {
          writeFileSync(options.output, text, { mode: 0o600 });
          console.log(`  ${count} entries written to ${options.output}`);
        } else process.stdout.write(text);
      }),
  )
  .addCommand(
    new Command('prune')
      .description('remove old entries and keep the rest verifiable')
      .requiredOption('--days <n>', 'keep this many days')
      .action(({ days }: { days: string }) => {
        refuseInsideAgent();
        const keep = Number(days);
        if (!(keep >= 1)) {
          console.error(chalk.red('  --days must be 1 or more'));
          process.exitCode = 1;
          return;
        }
        const before = new Date(Date.now() - keep * 86_400_000).toISOString();
        console.log(`  ${withStore((store) => store.prune(before, person()))} entries removed.`);
      }),
  );

// ── doctor ──

interface Check {
  name: string;
  state: 'ok' | 'warning' | 'error';
  detail: string;
}

export async function diagnose(project: string): Promise<Check[]> {
  const checks: Check[] = [];
  const add = (name: string, state: Check['state'], detail: string): void => {
    checks.push({ name, state, detail });
  };

  let store: GuardStore | null = null;
  try {
    store = new GuardStore();
    add('State', 'ok', store.home);
  } catch (error) {
    add(
      'State',
      'error',
      `${(error as Error).message}. Actions stay blocked until this works. After a Node.js upgrade, reinstall hawkeye-ai.`,
    );
  }

  const states = hookStates(project);
  const guards = states.filter((s) => s.guards && !s.problem);
  for (const state of states.filter((s) => s.problem)) add('Hooks', 'error', state.problem!);
  if (guards.length === 0)
    add('Hooks', 'error', 'No agent is checked here. Run `hawkeye hooks install`.');
  for (const state of guards) {
    const label = `${state.target} (${state.scope})`;
    const problem = hookProblem(state.command);
    if (problem) add('Hooks', 'error', `${label}: ${problem}.`);
    else if (state.target === 'codex')
      add('Hooks', 'warning', `${label}: Codex runs the tool if the hook fails, and needs /hooks`);
    else if (!state.failsClosed)
      add('Hooks', 'warning', `${label}: tools run if the hook fails. Reinstall the hooks.`);
    else add('Hooks', 'ok', `${label}: tested, blocks if the hook fails`);
  }
  for (const target of ['claude', 'codex'])
    if (guards.filter((s) => s.target === target).length > 1)
      add('Hooks', 'warning', `${target} runs the hook twice. Keep one scope.`);

  if (store) {
    try {
      const config = await loadGuardConfig(project, store, store.home);
      if (config.problem) add('Policy', 'error', config.problem);
      else if (config.untrusted.length > 0)
        add(
          'Policy',
          'warning',
          `Ignored until \`hawkeye policy trust\`: ${config.untrusted.join(', ')}`,
        );
      else add('Policy', 'ok', `${config.failMode === 'open' ? 'fails open' : 'fails closed'}`);

      const guard = await Guard.open(project);
      const probe = await guard.preview({
        tool: 'Bash',
        input: { command: 'rm -rf ~' },
        session: 'doctor',
        agent: 'doctor',
        cwd: project,
        interactive: false,
      });
      guard.close();
      if (probe.decision === 'deny') add('Engine', 'ok', 'a destructive command is refused');
      else add('Engine', 'error', 'a destructive command would be allowed by this policy');

      const audit = store.verify();
      if (audit.ok) add('Audit log', 'ok', `${audit.entries} entries, intact`);
      else add('Audit log', 'error', audit.problem!);

      const outbox = store.outboxSize();
      const unseen = noticeProblem(store, config.alerts);
      if (unseen) add('Alerts', 'warning', `the Mac did not show the last one: ${unseen}`);
      else if (outbox.failing > 0)
        add('Alerts', 'warning', `${outbox.failing} could not be sent yet, retrying`);
      else if (config.alerts.length === 0) add('Alerts', 'ok', 'none configured');
      else
        add(
          'Alerts',
          'ok',
          config.alerts.map((t) => (t.type === 'mac' ? 'this Mac' : t.type)).join(', '),
        );
      for (const target of config.alerts.filter((t) => t.type === 'siem')) {
        const problem = store.get(`siem:${target.id}:error`);
        if (problem) add('Log platform', 'error', problem);
      }
      if (monitorAlive(store)) add('Monitor', 'ok', 'running');
      else
        add(
          'Monitor',
          'warning',
          'not running. The hooks still protect. To start it at login: hawkeye service install',
        );
      const team = store.get('team:server') ? teamState(store) : null;
      if (team?.problem) add('Team server', 'error', team.problem);
      else if (team)
        add(
          'Team server',
          team.at && Date.now() - Date.parse(team.at) < 5 * 60_000 ? 'ok' : 'warning',
          `last talk ${team.at ? day(team.at) : 'never'}`,
        );
      const shims = installedShims(store.home);
      const { policy, altered } = activePolicy(store);
      if (altered) add('Governor', 'error', `${altered}: apply the policy again`);
      else if (shims.length === 0)
        add('Governor', 'ok', 'not used: hawkeye governor shims install');
      else if (policy.mode === 'observe')
        add('Governor', 'warning', `observes ${shims.join(', ')}, blocks nothing`);
      else
        add(
          'Governor',
          'ok',
          `enforces ${shims.filter((t) => realBinary(t)).join(', ') || 'nothing, no tool found'}, ${approverNames(store, policy).length} approvers`,
        );
      const frozen = store.frozen();
      if (frozen) add('Freeze', 'warning', `every change is blocked: ${frozen.reason}`);
      if (store.stops().length > 0) add('Stops', 'warning', 'Some sessions are stopped');
      const key = join(store.home, 'audit.key');
      if (process.platform !== 'win32' && existsSync(key) && statSync(key).mode & 0o077)
        add('Permissions', 'error', 'audit.key can be read by other users');
    } finally {
      store.close();
    }
  }
  return checks;
}

export const doctorCommand = new Command('doctor')
  .description('check that the protection really works here')
  .option('--json', 'print JSON')
  .action(async ({ json }: { json?: boolean }) => {
    const checks = await diagnose(findProject(process.cwd()));
    if (json) console.log(JSON.stringify(checks, null, 2));
    else {
      const icon = { ok: chalk.green('✓'), warning: chalk.yellow('!'), error: chalk.red('✗') };
      console.log('');
      for (const { name, state, detail } of checks)
        console.log(`  ${icon[state]} ${name.padEnd(13)} ${printable(detail)}`);
      console.log('');
    }
    if (checks.some((c) => c.state === 'error')) process.exitCode = 1;
  });
