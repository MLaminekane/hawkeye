/** hawkeye governor, run, freeze, unfreeze, approvers: what a person uses to govern the agents. */

import {
  randomUUID,
  sign as signWith,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  verify as verifyWith,
} from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

import chalk from 'chalk';
import { Command, Option } from 'commander';
import {
  publicKeyText,
  readGovernorPolicy,
  stable,
  type GovernorDecision,
  type GovernorPolicy,
} from '@mklamine/hawkeye-core/governor';
import { GuardStore } from '@mklamine/hawkeye-core/protection';
import { inferAgentName } from '../agent-env.js';
import { addApprover, approverNames, approvers, removeApprover } from '../governor/approvers.js';
import { perform } from '../governor/exec.js';
import { identify, question, type PersonOptions } from '../governor/person.js';
import { activate, activePolicy, policyHistory } from '../governor/policy-store.js';
import {
  DEFAULT_TOOLS,
  governedPath,
  installedShims,
  installShims,
  realBinary,
  removeShims,
  shimDirectory,
} from '../governor/shims.js';
import { governedRuns, simulate } from '../governor/simulate.js';
import { POLICY_TEMPLATE } from '../governor/template.js';
import { person, printable, refuseInsideAgent } from './control.js';

const FILE = 'hawkeye.yaml';
const KEYS = 'governor:signers';
const DAY = 24 * 60 * 60_000;

/** Runs a command, prints its error in one line, closes the store. */
export async function withGuardStore(use: (store: GuardStore) => unknown): Promise<void> {
  const store = new GuardStore();
  try {
    await use(store);
  } catch (error) {
    console.error(chalk.red(`  ${error instanceof Error ? error.message : String(error)}`));
    process.exitCode = 1;
  } finally {
    store.close();
  }
}

/** Options to prove who you are, on every command that lowers the protection. */
export const asPerson = (command: Command): Command =>
  command
    .option('--as <name>', 'your name, when approvers are registered')
    .option('--code-stdin', 'read your code from the standard input');

// ── Signed files ──

interface Bundle {
  format: 'hawkeye-policy';
  source: string;
  key: string;
  signature: string;
}

const signers = (store: GuardStore): Record<string, string> =>
  JSON.parse(store.unseal(KEYS) ?? '{}') as Record<string, string>;

/** Text of the policy and who signed it. Once a signer is trusted, only signed files count. */
function readSource(store: GuardStore, file: string): { source: string; signedBy: string | null } {
  if (!existsSync(file)) throw new Error(`${file} does not exist: hawkeye governor init`);
  const text = readFileSync(file, 'utf8');
  const trusted = signers(store);
  if (!file.endsWith('.json')) {
    if (Object.keys(trusted).length > 0)
      throw new Error(
        `This machine only accepts policies signed by ${Object.values(trusted).join(', ')}`,
      );
    return { source: text, signedBy: null };
  }
  const bundle = JSON.parse(text) as Partial<Bundle>;
  if (bundle.format !== 'hawkeye-policy' || !bundle.source || !bundle.key || !bundle.signature)
    throw new Error(`${file} is not a signed policy`);
  const name = trusted[bundle.key];
  if (!name) throw new Error('Signed with a key this machine does not trust');
  const key = createPublicKey({
    key: Buffer.from(bundle.key, 'base64'),
    type: 'spki',
    format: 'der',
  });
  if (
    !verifyWith(
      null,
      Buffer.from(stable(bundle.source)),
      key,
      Buffer.from(bundle.signature, 'base64'),
    )
  )
    throw new Error('The signature is not valid: the file was changed');
  return { source: bundle.source, signedBy: name };
}

async function parse(source: string): Promise<GovernorPolicy> {
  const { parse: parseYaml } = await import('yaml');
  const { policy, errors, warnings } = readGovernorPolicy(parseYaml(source));
  for (const warning of warnings) console.log(chalk.yellow(`  ! ${warning}`));
  if (errors.length > 0) throw new Error(`The policy is refused:\n    ${errors.join('\n    ')}`);
  return policy;
}

// ── Display ──

const COLOUR: Record<GovernorDecision, (text: string) => string> = {
  allow: chalk.green,
  approve: chalk.yellow,
  deny: chalk.red,
};
const show = (decision: GovernorDecision): string => COLOUR[decision](decision.padEnd(7));

/** Prints what changes for the commands already seen. */
function printImpact(store: GuardStore, policy: GovernorPolicy, days: number): void {
  const runs = governedRuns(store, new Date(Date.now() - days * DAY).toISOString());
  if (runs.length === 0) {
    console.log(`  No governed command in the last ${days} days: nothing to compare with.`);
    return;
  }
  const results = simulate(runs, activePolicy(store).policy, policy);
  const count = (decision: GovernorDecision): number =>
    results.filter((r) => r.after === decision).length;
  console.log(
    `  On the ${results.length} commands of the last ${days} days: ${count('allow')} allowed, ${count('approve')} asked, ${count('deny')} refused.`,
  );
  const changed = results.filter((r) => r.after !== r.before);
  for (const item of changed.slice(-20))
    console.log(
      `    ${show(item.before)} → ${show(item.after)} ${printable(item.action).slice(0, 80)}  ${chalk.dim(`${item.environment}, ${item.source}`)}`,
    );
  console.log(chalk.dim(`  ${changed.length} decisions change.`));
}

const list = (values: string[]): string => (values.length > 0 ? values.join(', ') : 'none');

// ── governor ──

const status = new Command('status')
  .description('show the policy in force, the shims and the freeze')
  .option('--json', 'print JSON')
  .action(({ json }: { json?: boolean }) =>
    withGuardStore((store) => {
      const { policy, version, altered } = activePolicy(store);
      const frozen = store.frozen();
      const shims = installedShims();
      const names = approverNames(store, policy);
      const waiting = store.approvals('pending').filter((a) => a.detail).length;
      if (json)
        return console.log(
          JSON.stringify(
            {
              mode: policy.mode,
              version: version?.number ?? null,
              altered,
              frozen,
              shims,
              approvers: names,
              waiting,
            },
            null,
            2,
          ),
        );
      console.log('');
      if (altered)
        console.log(
          chalk.red(`  ✗ ${altered}. Strict defaults apply until a person applies a policy.`),
        );
      console.log(
        `  Policy     ${version ? `version ${version.number}, by ${printable(version.by)}, ${version.time.slice(0, 16).replace('T', ' ')}` : 'built-in, no hawkeye.yaml applied yet'}`,
      );
      console.log(
        `  Mode       ${policy.mode === 'enforce' ? chalk.green('enforce') : chalk.yellow('observe: recorded, not blocked')}`,
      );
      console.log(
        `  Freeze     ${frozen ? chalk.red(`on, by ${printable(frozen.by)}: ${printable(frozen.reason)}`) : 'off'}`,
      );
      console.log(`  Shims      ${list(shims)}`);
      console.log(`  Approvers  ${names.length > 0 ? list(names) : 'any person at this terminal'}`);
      if (policy.approvals.twoPeople.length > 0 && names.length < 2)
        console.log(chalk.dim('             two people cannot be asked until two approvers exist'));
      console.log(`  Waiting    ${waiting}`);
      console.log('');
    }),
  );

const init = new Command('init').description('write a first hawkeye.yaml').action(() => {
  if (existsSync(FILE)) {
    console.error(chalk.red(`  ${FILE} already exists.`));
    process.exitCode = 1;
    return;
  }
  writeFileSync(FILE, POLICY_TEMPLATE);
  console.log(`  ${FILE} written. Name your environments, then: hawkeye governor apply`);
});

const lint = new Command('lint')
  .description('check a policy file')
  .argument('[file]', 'policy file', FILE)
  .action((file: string) =>
    withGuardStore(async () => {
      await parse(readFileSync(file, 'utf8'));
      console.log(chalk.green('  Valid.'));
    }),
  );

const simulateCommand = new Command('simulate')
  .description('show what a policy would change for the commands already seen')
  .argument('[file]', 'policy file', FILE)
  .option('--days <n>', 'how far to look back', '30')
  .action((file: string, { days }: { days: string }) =>
    withGuardStore(async (store) => {
      printImpact(store, await parse(readFileSync(file, 'utf8')), Number(days) || 30);
    }),
  );

const apply = asPerson(
  new Command('apply')
    .description('put a policy in force')
    .argument('[file]', 'hawkeye.yaml, or a signed .json', FILE)
    .option('--enforce', 'refuse to apply a policy that only observes'),
).action((file: string, options: PersonOptions & { enforce?: boolean }) => {
  refuseInsideAgent();
  return withGuardStore(async (store) => {
    const { source, signedBy } = readSource(store, file);
    const policy = await parse(source);
    if (options.enforce && policy.mode !== 'enforce')
      throw new Error('mode is not enforce in this file');
    printImpact(store, policy, 30);
    const by = await identify(store, options);
    const version = activate(store, { by, source, policy, signedBy });
    console.log(
      chalk.green(`  Version ${version.number} is in force, mode ${policy.mode}.`),
      chalk.dim(`To go back: hawkeye governor rollback`),
    );
    if (installedShims().length === 0)
      console.log(chalk.yellow('  No shim yet: hawkeye governor shims install'));
  });
});

const history = new Command('history')
  .description('list the policies applied on this machine')
  .action(() =>
    withGuardStore((store) => {
      const active = activePolicy(store).version?.number;
      const versions = policyHistory(store);
      if (versions.length === 0) return console.log('  No policy was applied yet.');
      for (const v of versions)
        console.log(
          `  ${v.number === active ? chalk.green('●') : ' '} ${String(v.number).padStart(3)}  ${v.time.slice(0, 16).replace('T', ' ')}  ${printable(v.by)}  ${v.policy.mode}  ${chalk.dim(v.hash)}${v.restores ? chalk.dim(`  restores ${v.restores}`) : ''}${v.signedBy ? chalk.dim(`  signed by ${printable(v.signedBy)}`) : ''}`,
        );
    }),
  );

const showCommand = new Command('show')
  .description('print the text of the policy in force, or of an older version')
  .argument('[version]', 'number of the version')
  .action((number?: string) =>
    withGuardStore((store) => {
      const version = number
        ? policyHistory(store).find((v) => v.number === Number(number))
        : activePolicy(store).version;
      if (!version) throw new Error(number ? `No version ${number}` : 'No policy was applied yet');
      process.stdout.write(version.source);
    }),
  );

const rollback = asPerson(
  new Command('rollback')
    .description('put an earlier policy back in force')
    .argument('[version]', 'number of the version, the previous one by default'),
).action((number: string | undefined, options: PersonOptions) => {
  refuseInsideAgent();
  return withGuardStore(async (store) => {
    const versions = policyHistory(store);
    const active = activePolicy(store).version;
    const wanted = number
      ? versions.find((v) => v.number === Number(number))
      : versions.find((v) => v.number < (active?.restores ?? active?.number ?? Infinity));
    if (!wanted) throw new Error(number ? `No version ${number}` : 'No earlier version');
    const by = await identify(store, options);
    const { source, policy, signedBy } = wanted;
    const version = activate(store, { by, source, policy, signedBy, restores: wanted.number });
    console.log(
      chalk.green(
        `  Version ${wanted.number} is back in force, as version ${version.number}, mode ${policy.mode}.`,
      ),
    );
  });
});

// ── Signing ──

const keygen = new Command('keygen')
  .description('create a key to sign policies for other machines')
  .argument('<file>', 'where to write the private key')
  .action((file: string) => {
    refuseInsideAgent();
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), {
      mode: 0o600,
      flag: 'wx',
    });
    console.log(`  Private key: ${file}. Keep it away from the machines where agents run.`);
    console.log('  On each machine: hawkeye governor trust-signer <name> \\');
    console.log(`    ${publicKeyText(publicKey)}`);
  });

const signCommand = new Command('sign')
  .description('sign a policy file, to send it to other machines')
  .argument('<key>', 'private key made by keygen')
  .argument('[file]', 'policy file', FILE)
  .option('-o, --output <file>', 'signed file', 'hawkeye.signed.json')
  .action((keyFile: string, file: string, { output }: { output: string }) =>
    withGuardStore(async () => {
      const source = readFileSync(file, 'utf8');
      await parse(source);
      const key = createPrivateKey(readFileSync(keyFile, 'utf8'));
      const bundle: Bundle = {
        format: 'hawkeye-policy',
        source,
        key: publicKeyText(createPublicKey(key)),
        signature: signWith(null, Buffer.from(stable(source)), key).toString('base64'),
      };
      writeFileSync(output, `${JSON.stringify(bundle, null, 2)}\n`);
      console.log(`  ${output} written. On the other machine: hawkeye governor apply ${output}`);
    }),
  );

const trustSigner = asPerson(
  new Command('trust-signer')
    .description('only accept policies signed with this key from now on')
    .argument('<name>', 'who signs')
    .argument('<key>', 'public key printed by keygen'),
).action((name: string, key: string, options: PersonOptions) => {
  refuseInsideAgent();
  return withGuardStore(async (store) => {
    createPublicKey({ key: Buffer.from(key, 'base64'), type: 'spki', format: 'der' });
    const by = await identify(store, options);
    store.seal(KEYS, JSON.stringify({ ...signers(store), [key]: name }));
    store.append({
      kind: 'policy',
      actor: by,
      tool: 'governor',
      reason: `Policies signed by ${name} are accepted, others are not`,
    });
    console.log(chalk.green(`  From now on, only signed policies are accepted.`));
  });
});

// ── Shims ──

const shims = new Command('shims')
  .description('put the governor in front of the tools of the agents')
  .addCommand(
    new Command('install')
      .argument('[tools...]', `tools to govern (default: ${DEFAULT_TOOLS.join(', ')})`)
      .action((tools: string[]) => {
        try {
          const done = installShims(tools.length > 0 ? tools : undefined);
          console.log(chalk.green(`  Installed: ${done.join(', ')}`));
          const missing = done.filter((t) => !realBinary(t));
          if (missing.length > 0)
            console.log(chalk.dim(`  Not on this machine yet: ${missing.join(', ')}`));
          console.log(`  Folder: ${shimDirectory()}`);
          console.log('  Your own terminal does not change. Agents use them when:');
          console.log('    - they start with: hawkeye run -- claude');
          console.log('    - or Claude Code has the Hawkeye hooks: hawkeye hooks install');
        } catch (error) {
          console.error(chalk.red(`  ${(error as Error).message}`));
          process.exitCode = 1;
        }
      }),
  )
  .addCommand(
    new Command('remove').action(() => {
      refuseInsideAgent();
      const removed = removeShims();
      console.log(removed.length > 0 ? `  Removed: ${removed.join(', ')}` : '  No shim here.');
    }),
  );

const slack = new Command('slack')
  .description('ask the approvers on Slack. Leave it running, away from the agents')
  .addOption(new Option('--api <url>').hideHelp())
  .action(({ api }: { api?: string }) => {
    refuseInsideAgent();
    return withGuardStore(async (store) => {
      const { HAWKEYE_SLACK_BOT_TOKEN: botToken, HAWKEYE_SLACK_APP_TOKEN: appToken } = process.env;
      if (!botToken || !appToken)
        throw new Error(
          'Set HAWKEYE_SLACK_BOT_TOKEN (xoxb-…) and HAWKEYE_SLACK_APP_TOKEN (xapp-…)',
        );
      if (!activePolicy(store).policy.slack)
        throw new Error('The policy in force has no `slack` section');
      const { runSlack } = await import('../governor/slack.js');
      const stop = new AbortController();
      for (const name of ['SIGINT', 'SIGTERM'] as const) process.once(name, () => stop.abort());
      await runSlack(store, {
        botToken,
        appToken,
        signal: stop.signal,
        log: (text) =>
          console.log(`  ${new Date().toISOString().slice(11, 19)}  ${printable(text)}`),
        ...(api ? { api } : {}),
      });
    });
  });

export const governorCommand = new Command('governor')
  .description('decide what agents may do with kubectl, terraform, aws and others')
  .addCommand(status, { isDefault: true });
for (const command of [
  init,
  lint,
  simulateCommand,
  apply,
  showCommand,
  history,
  rollback,
  shims,
  keygen,
  signCommand,
  trustSigner,
  slack,
])
  governorCommand.addCommand(command);

// ── run ──

export const runCommand = new Command('run')
  .description('start an agent behind the governor: hawkeye run -- claude')
  .argument('<command...>', 'agent and its arguments')
  .option('--agent <name>', 'name used by the policy and the journal')
  .option('--intent <text>', 'what the agent is supposed to do, shown to the approver')
  .option('--passport <token>', 'mandate given by `hawkeye passport issue`')
  .option('--contain', 'macOS: let the system block credentials, other folders and other hosts')
  .passThroughOptions()
  .action(
    async (
      words: string[],
      options: { agent?: string; intent?: string; contain?: boolean; passport?: string },
    ) => {
      refuseInsideAgent();
      if (installedShims().length === 0) installShims();
      if (options.passport) process.env.HAWKEYE_PASSPORT = options.passport;
      if (options.contain) {
        try {
          const { runContained } = await import('../contain/run.js');
          process.exitCode = await runContained(words, {
            agent: options.agent ?? inferAgentName(words[0]!),
            ...(options.intent ? { intent: options.intent } : {}),
            say: (text) => console.error(chalk.dim(`  ${text}`)),
          });
        } catch (error) {
          console.error(chalk.red(`  ${(error as Error).message}`));
          process.exitCode = 1;
        }
        return;
      }
      process.env.PATH = governedPath();
      process.env.HAWKEYE_AGENT = options.agent ?? inferAgentName(words[0]!);
      process.env.HAWKEYE_SESSION = randomUUID();
      if (options.intent) process.env.HAWKEYE_INTENT = options.intent;
      console.error(chalk.dim(`  Governed: ${installedShims().join(', ')}`));
      try {
        process.exitCode = await perform(words[0]!, words.slice(1));
      } catch (error) {
        console.error(chalk.red(`  ${words[0]}: ${(error as Error).message}`));
        process.exitCode = 127;
      }
    },
  );

// ── freeze ──

export const freezeCommand = new Command('freeze')
  .description('block every change made by agents, let them read')
  .argument('[reason...]', 'shown to the agents')
  .action((words: string[]) =>
    withGuardStore((store) => {
      store.freeze(words.join(' ') || 'frozen by a person', person());
      console.log(chalk.red('  Frozen. Agents can read, nothing else.'));
      console.log(
        chalk.dim('  A command already running is not interrupted. To resume: hawkeye unfreeze'),
      );
      if (installedShims().length === 0)
        console.log(
          chalk.yellow('  No shim is installed: only agents with the Hawkeye hooks are frozen.'),
        );
    }),
  );

export const unfreezeCommand = asPerson(
  new Command('unfreeze').description('let agents change things again, under the policy'),
).action((options: PersonOptions) => {
  refuseInsideAgent();
  return withGuardStore(async (store) => {
    if (!store.frozen()) return console.log('  Nothing is frozen.');
    store.unfreeze(await identify(store, options));
    console.log(chalk.green('  Agents can change things again, under the policy.'));
  });
});

// ── approvers ──

export const approversCommand = new Command('approvers')
  .description('people who can say yes to an agent, each with a code')
  .addCommand(
    new Command('list').action(() =>
      withGuardStore((store) => {
        const names = approvers(store).map((a) => a.name);
        console.log(
          names.length > 0
            ? names.map((n) => `  ${n}`).join('\n')
            : '  Nobody yet: anyone at a terminal of this account can approve.\n  hawkeye approvers add <name>',
        );
      }),
    ),
    { isDefault: true },
  )
  .addCommand(
    asPerson(new Command('add').argument('<name>')).action(
      (name: string, options: PersonOptions) => {
        refuseInsideAgent();
        return withGuardStore(async (store) => {
          // The first one needs nobody. After that, an approver vouches for the next.
          const lines = options.codeStdin ? readFileSync(0, 'utf8').trim().split('\n') : [];
          const known = approvers(store).length > 0;
          const by = await identify(
            store,
            options.codeStdin && known ? { ...options, code: lines.shift() ?? '' } : options,
          );
          let code = lines[0]?.trim() ?? '';
          if (!options.codeStdin) {
            code = await question(`  New code for ${name}, 6 characters or more: `, true);
            if ((await question('  Again: ', true)) !== code)
              throw new Error('The two codes differ');
          }
          addApprover(store, name, code, by);
          console.log(chalk.green(`  ${name} can approve. From now on, approvals need a code.`));
        });
      },
    ),
  )
  .addCommand(
    asPerson(new Command('remove').argument('<name>')).action(
      (name: string, options: PersonOptions) => {
        refuseInsideAgent();
        return withGuardStore(async (store) => {
          const by = await identify(store, options);
          if (!removeApprover(store, name, by)) throw new Error(`${name} is not an approver`);
          console.log(`  ${name} can no longer approve.`);
        });
      },
    ),
  );
