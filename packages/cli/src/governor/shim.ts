/**
 * `hawkeye shim <tool> -- <arguments>`: what runs instead of the tool.
 *
 * classify → find the place → apply the policy → preview → ask a person → run → record.
 * Any failure on the way refuses the command, unless it only reads.
 */

import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  classify,
  govern,
  resolveTarget,
  type Classification,
  type GovernorVerdict,
  type Target,
} from '@mklamine/hawkeye-core/governor';
import {
  fingerprint,
  redact,
  type AuditInput,
  type GovernedApproval,
} from '@mklamine/hawkeye-core/protection';
import { findProject, Guard } from '../guard.js';
import { answerProblem, approverNames } from './approvers.js';
import { perform } from './exec.js';
import { lookAhead, readContent, type Look } from './look.js';
import { findPlace } from './place.js';
import { sessionPassport, type Holder } from './passports.js';
import { activePolicy } from './policy-store.js';
import { realBinary } from './shims.js';

/** Exit code of a refusal, so that a script can tell it from an error of the tool. */
export const REFUSED = 77;
const HOUR = 60 * 60_000;

export interface Caller {
  agent: string;
  session: string;
  intent: string | null;
}

/** Who runs this. Written by `hawkeye run` or by the hook, and guessed otherwise. */
export function caller(project: string, env: NodeJS.ProcessEnv = process.env): Caller {
  const agent =
    env.HAWKEYE_AGENT ||
    (env.CLAUDECODE
      ? 'claude-code'
      : env.CODEX_SANDBOX || env.CODEX_THREAD_ID
        ? 'codex'
        : 'unidentified');
  return {
    agent,
    session: env.HAWKEYE_SESSION || env.CODEX_THREAD_ID || `${agent}:${project}`,
    intent: env.HAWKEYE_INTENT?.slice(0, 500) || null,
  };
}

const quote = (word: string): string =>
  /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, "'\\''")}'`;

export const commandText = (tool: string, args: string[]): string =>
  [tool, ...args].map(quote).join(' ');

const say = (text: string): void => {
  process.stderr.write(`${text}\n`);
};

interface Refusal {
  reason: string;
  effect?: string;
  environment?: string;
  resources?: string[];
  approval?: string;
  /** What the agent should do next. */
  next: string;
}

/** For the person who reads the terminal, then for the program that reads the output. */
function refuse(refusal: Refusal): number {
  say(`hawkeye: refused, ${refusal.reason}`);
  say(`hawkeye: ${refusal.next}`);
  say(JSON.stringify({ hawkeye: { decision: 'refused', ...refusal } }));
  return REFUSED;
}

const NO_DETOUR = 'Do not look for another way to do the same thing: tell the user.';

export async function runShim(args: string[]): Promise<number> {
  const tool = args[0] ?? '';
  const given = args[1] === '--' ? args.slice(2) : args.slice(1);
  const call = classify(tool, given);
  const binary = realBinary(tool);
  if (!binary) {
    say(`${tool}: command not found`);
    return 127;
  }
  let guard: Guard | null = null;
  try {
    guard = await Guard.open(findProject(process.cwd()));
    return await new Run(guard, call, given, binary).start();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (call.effect === 'read' && !call.files.includes('-')) {
      say(`hawkeye: not recorded, ${message}`);
      return perform(binary, given);
    }
    return refuse({
      reason: `Hawkeye could not check this command (${redact(message).slice(0, 300)})`,
      effect: call.effect,
      next: 'Changes are blocked until it works again. A person can run `hawkeye doctor`.',
    });
  } finally {
    guard?.close();
  }
}

class Run {
  private readonly id = randomUUID().slice(0, 8);
  private readonly who: Caller;
  private readonly text: string;
  private look: Look = { preview: '', proof: '' };
  private facts: Record<string, string> = {};

  constructor(
    private readonly guard: Guard,
    private readonly call: Classification,
    private readonly args: string[],
    private readonly binary: string,
  ) {
    this.who = caller(guard.config.project);
    this.text = commandText(call.tool, args);
  }

  async start(): Promise<number> {
    try {
      return await this.decide();
    } finally {
      if (this.look.folder) rmSync(this.look.folder, { recursive: true, force: true });
    }
  }

  private entry(more: Partial<AuditInput>): Omit<AuditInput, 'kind'> {
    const { agent, session } = this.who;
    return {
      actor: agent,
      agent,
      session,
      project: this.guard.config.project,
      tool: this.call.tool,
      action: this.text,
      ...more,
    };
  }

  private async decide(): Promise<number> {
    const { guard, call, args, binary, who } = this;
    const { store } = guard;

    const stop = store.stopped(who.session);
    if (stop) {
      const reason = `this session was stopped by ${stop.by}: ${stop.reason}`;
      store.append({ kind: 'decision', ...this.entry({ decision: 'deny', reason }) });
      return refuse({ reason, next: 'Only a person can resume it, with `hawkeye resume`.' });
    }

    // Tells the hook that the shell of this session goes through the shims.
    if (process.env.HAWKEYE_SESSION && Date.now() - (store.session(who.session).shimAt ?? 0) > HOUR)
      store.updateSession(who.session, (state) => ({ ...state, shimAt: Date.now() }));

    const { policy, version, altered } = activePolicy(store);
    const passport = this.passport();
    // A person ended it, or its time is over: this holds even while the policy only observes.
    if (passport?.problem && call.effect !== 'read') {
      const reason = passport.problem;
      store.append({ kind: 'decision', ...this.entry({ decision: 'deny', reason }) });
      guard.alert('blocked', { ...this.entry({ decision: 'deny', reason }) });
      return refuse({ reason, effect: call.effect, next: `Reading still works. ${NO_DETOUR}` });
    }
    if (altered) {
      const entry = this.entry({ reason: `Governor policy: ${altered}. Strict defaults apply` });
      store.append({ kind: 'error', ...entry });
      guard.alert('settings_changed', { ...entry });
    }

    const content = await readContent(call, args, binary);
    this.look = { preview: '', proof: content.proof };

    const limits = Object.keys(policy.agents).length > 0 || passport !== null;
    const ruleOnReads = policy.rules.some((r) => !r.effects || r.effects.includes('read'));
    const needsPlace =
      call.effect !== 'read' || limits || ruleOnReads || policy.defaults.read !== 'allow';
    const facts = needsPlace ? findPlace(call, binary, realBinary) : { ...call.hints };
    this.facts = facts;
    const judge = (): { target: Target; verdict: GovernorVerdict } => {
      const target = resolveTarget(policy, facts, call.resources);
      const since = new Date(Date.now() - HOUR).toISOString();
      const verdict = govern(policy, {
        classification: call,
        target,
        agent: who.agent,
        passport: passport?.passport ?? null,
        frozen: store.frozen(),
        newPlace: this.newPlace(facts),
        recentChanges: {
          agent: store.changesSince(since, who.agent),
          all: store.changesSince(since),
        },
      });
      return { target, verdict };
    };

    let { target, verdict } = judge();
    const observe = policy.mode === 'observe' && verdict.source !== 'freeze';
    const plans = /^(terraform|tofu)$/.test(call.tool) && /^(apply|destroy)$/.test(call.verb);
    if (!observe && verdict.decision !== 'deny' && (verdict.decision === 'approve' || plans)) {
      if (plans) say(`hawkeye: planning, to know what \`${call.tool} ${call.verb}\` would change…`);
      const look = lookAhead(call, args, binary, content.input);
      this.look = { ...look, proof: `${content.proof}${look.proof}` };
      if (look.failure) {
        process.stderr.write(`${look.failure.output}\n`);
        return look.failure.code;
      }
      // The plan can be more serious than the words of the command.
      ({ target, verdict } = judge());
    }

    const detail = {
      run: this.id,
      effect: call.effect,
      verb: call.verb,
      environment: target.environment,
      ...(target.assumed && needsPlace ? { assumed: true } : {}),
      facts: target.facts,
      resources: call.resources.slice(0, 50),
      source: verdict.source,
      policy: version ? version.number : 0,
      ...(who.intent ? { intent: who.intent } : {}),
      ...(passport
        ? {
            passport: passport.passport.id,
            mandate: passport.passport.mandate,
            owner: passport.passport.owner,
          }
        : {}),
      ...(this.look.preview ? { preview: this.look.preview.slice(0, 4000) } : {}),
    };
    const record = (
      decision: 'allow' | 'ask' | 'deny',
      reason: string,
      more: object = {},
    ): void => {
      const score = { read: 0, write: 0.4, unknown: 0.7, exposure: 0.9, destructive: 0.9 }[
        call.effect
      ];
      const entry = this.entry({ decision, reason, score, detail: { ...detail, ...more } });
      store.append({ kind: 'decision', ...entry });
      if (decision === 'deny') guard.alert('blocked', { ...entry });
      if (decision === 'ask')
        guard.alert('approval_needed', {
          ...entry,
          approvalId: (more as { approval?: string }).approval,
        });
    };

    if (observe) {
      const would = verdict.decision;
      record(
        'allow',
        would === 'allow'
          ? verdict.reason
          : `Observed only, would ${would === 'deny' ? 'refuse' : 'ask'}: ${verdict.reason}`,
        { would },
      );
      return this.execute(content.input);
    }
    if (verdict.decision === 'deny') {
      record('deny', verdict.reason);
      return refuse({
        reason: verdict.reason,
        effect: call.effect,
        environment: target.environment,
        resources: call.resources.slice(0, 20),
        next: `Decided by: ${verdict.source}. ${NO_DETOUR}`,
      });
    }
    if (verdict.decision === 'allow') {
      // The policy agrees, but terraform would still have asked its own question.
      if (
        plans &&
        call.effect !== 'read' &&
        !call.files[0] &&
        !this.args.some((a) => /^--?auto-approve(=true)?$/.test(a))
      ) {
        say(this.look.preview.replace(/^/gm, '  '));
        say('hawkeye: the policy allows this plan. Add -auto-approve to apply it.');
        return 1;
      }
      record('allow', verdict.reason);
      return this.execute(content.input);
    }

    // ── A person must agree ──

    const key = this.key(facts);
    const people = verdict.twoPeople && approverNames(store, policy).length >= 2 ? 2 : 1;
    const serious = call.effect !== 'write';
    const base = {
      effect: call.effect,
      environment: target.environment,
      resources: call.resources.slice(0, 20),
    };
    const once = policy.approvals.validSeconds * 1000;

    // Said yes earlier, after the command had stopped waiting.
    let scope = store.consumeApproval(key, who.session, once);
    let approval: string | undefined;
    if (!scope) {
      const refusedAt = store.refusedAt(key);
      if (refusedAt && Date.now() - refusedAt < policy.approvals.retryAfterSeconds * 1000) {
        const reason = 'a person already refused this exact command';
        record('deny', reason);
        return refuse({ reason, ...base, next: NO_DETOUR });
      }
      const request: GovernedApproval = {
        effect: call.effect,
        environment: target.environment,
        facts: target.facts,
        resources: call.resources.slice(0, 50),
        preview: this.look.preview.slice(0, 4000),
        intent: who.intent ?? passport?.passport.mandate ?? null,
        people,
        onceOnly: serious,
        confirm: serious ? confirmWord(call, target) : null,
      };
      approval = store.requestApproval({
        fingerprint: key,
        project: guard.config.project,
        session: who.session,
        agent: who.agent,
        tool: call.tool,
        action: this.text,
        reason: verdict.reason,
        score: serious ? 0.9 : 0.5,
        detail: request,
      });
      record('ask', verdict.reason, { approval, people });
      say(`hawkeye: waiting for ${people === 2 ? 'two people' : 'a person'}. ${verdict.reason}`);
      if (this.look.preview) say(this.look.preview.replace(/^/gm, '  '));
      const elsewhere = answerProblem(store, policy);
      if (policy.approvals.waitSeconds > 0)
        say(
          `hawkeye: ${elsewhere ? 'on the team server' : `in another terminal, \`hawkeye approve ${approval}\``} (${policy.approvals.waitSeconds} s)`,
        );

      const answer = await this.wait(approval, policy.approvals.waitSeconds * 1000);
      if (answer !== 'approved') {
        const reason =
          answer === 'refused'
            ? `${store.approval(approval)?.decidedBy ?? 'a person'} refused: ${verdict.reason}`
            : `nobody answered in ${policy.approvals.waitSeconds} seconds: ${verdict.reason}`;
        record('deny', reason, { approval });
        return refuse({
          reason,
          ...base,
          approval,
          next:
            answer === 'refused'
              ? NO_DETOUR
              : `A person can still allow this exact command ${elsewhere ? 'on the team server' : `with \`hawkeye approve ${approval}\``}. Then run it again. ${NO_DETOUR}`,
        });
      }
      scope = store.consumeApproval(key, who.session, once);
      if (!scope) throw new Error('the approval was withdrawn');
    }

    if (serious && policy.approvals.delaySeconds > 0) {
      say(`hawkeye: starts in ${policy.approvals.delaySeconds} s. \`hawkeye freeze\` cancels it.`);
      await sleep(policy.approvals.delaySeconds * 1000);
    }
    // The world may have changed while people were reading.
    const now = judge();
    const files = await readContent(
      { ...call, files: call.files.filter((f) => f !== '-') },
      args,
      binary,
    );
    const same = content.input ? true : files.proof === content.proof;
    const problem =
      now.verdict.decision === 'deny'
        ? now.verdict.reason
        : this.passport()?.problem
          ? 'the passport of the agent ended meanwhile'
          : store.stopped(who.session)
            ? 'this session was stopped'
            : same
              ? null
              : 'the files changed after the approval';
    if (problem) {
      record('deny', problem, approval ? { approval } : {});
      return refuse({ reason: problem, ...base, next: NO_DETOUR });
    }
    const by = approval ? store.approval(approval)?.decidedBy : null;
    record(
      'allow',
      `Approved${by ? ` by ${by}` : ''} (${scope}): ${verdict.reason}`,
      approval ? { approval } : {},
    );
    say('hawkeye: approved');
    return this.execute(content.input);
  }

  /** Its agent is the one that works, whatever the environment says. */
  private passport(): Holder | null {
    let holder: Holder | null;
    try {
      holder = sessionPassport(this.guard.store, this.who.session);
    } catch (error) {
      throw new Error(
        `passport refused, ${error instanceof Error ? error.message : String(error)}`,
        {
          cause: error,
        },
      );
    }
    if (holder) this.who.agent = holder.passport.agent;
    return holder;
  }

  /** The account, the server or the host: what a name cannot hide. */
  private place(facts: Record<string, string>): string | null {
    const name = ['account', 'server', 'project', 'subscription', 'host'].find((n) => facts[n]);
    return name ? `${name} ${facts[name]}` : null;
  }

  private knownPlaces(): string[] {
    const saved = this.guard.store.get(`governor:places:${this.who.agent}`);
    return saved ? (JSON.parse(saved) as string[]) : [];
  }

  private newPlace(facts: Record<string, string>): string | null {
    const place = this.place(facts);
    // By tool: a first `aws` after many `kubectl` is not a surprise.
    const known = this.knownPlaces().filter((p) => p.startsWith(`${this.call.tool} `));
    return place && known.length > 0 && !known.includes(`${this.call.tool} ${place}`)
      ? place
      : null;
  }

  /** An approval covers these arguments, in this place, with these files. */
  private key(facts: Record<string, string>): string {
    return fingerprint(
      `governor:${this.call.tool}`,
      { args: this.args, facts, proof: this.look.proof, cwd: process.cwd() },
      this.guard.config.project,
    );
  }

  private async wait(id: string, limit: number): Promise<'approved' | 'refused' | 'timeout'> {
    const end = Date.now() + limit;
    for (;;) {
      const status = this.guard.store.approval(id)?.status;
      if (status === 'approved' || status === 'refused') return status;
      if (Date.now() >= end) return 'timeout';
      await sleep(Math.min(300, Math.max(end - Date.now(), 1)));
    }
  }

  private async execute(input: Buffer | undefined): Promise<number> {
    const place = this.call.effect === 'read' ? null : this.place(this.facts);
    if (place) {
      const known = this.knownPlaces();
      const item = `${this.call.tool} ${place}`;
      if (!known.includes(item))
        this.guard.store.set(
          `governor:places:${this.who.agent}`,
          JSON.stringify([...known, item].slice(-200)),
        );
    }
    const begin = Date.now();
    const code = await perform(this.binary, this.look.args ?? this.args, input);
    if (this.call.effect !== 'read')
      try {
        this.guard.store.append({
          kind: 'result',
          ...this.entry({
            reason: code === 0 ? 'Done' : `Failed with code ${code}`,
            detail: {
              run: this.id,
              exit: code,
              seconds: Math.round((Date.now() - begin) / 100) / 10,
            },
          }),
        });
      } catch (error) {
        // It already ran: hiding its exit code would help nobody.
        say(
          `hawkeye: result not recorded, ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    return code;
  }
}

/** What a person types again before something that cannot be undone. */
function confirmWord(call: Classification, target: Target): string {
  const name = call.resources[0]?.split(' ')[0]?.split('/').pop();
  return name && name.length <= 60 && !name.startsWith('(') ? name : target.environment;
}
