/** `hawkeye run --contain`: starts an agent that the system itself keeps in its project. */

import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rootCertificates } from 'node:tls';
import { perform } from '../governor/exec.js';
import { activePolicy } from '../governor/policy-store.js';
import { governedPath, shimDirectory } from '../governor/shims.js';
import { findProject, Guard } from '../guard.js';
import { Broker } from './broker.js';
import { Egress, type EgressOptions } from './egress.js';
import {
  agentProfile,
  checkSandbox,
  realPath,
  SANDBOX,
  toolProfile,
  writableRoots,
} from './profile.js';

/** Given to the tools by the broker instead. */
const REMOVED =
  /^(AWS_(ACCESS_KEY_ID|SECRET_ACCESS_KEY|SESSION_TOKEN)|SSH_AUTH_SOCK|HAWKEYE_SLACK_\w+)$/;
const CREDENTIAL = /(TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS|_KEY|_PAT)$/i;

export interface ContainOptions {
  agent: string;
  intent?: string;
  say: (text: string) => void;
  /** `leak-test`. */
  look?: EgressOptions['look'];
}

/** The settings that programs read to find who they trust. Those of the person are kept. */
function trust(certificate: string, folder: string): NodeJS.ProcessEnv {
  const read = (path: string | undefined): string => {
    try {
      return path ? `${readFileSync(path, 'utf8').trim()}\n` : '';
    } catch {
      return '';
    }
  };
  const write = (name: string, text: string): string => {
    const path = join(folder, name);
    writeFileSync(path, text);
    return path;
  };
  const { env } = process;
  const own = [
    ...new Set([
      env.CODEX_CA_CERTIFICATE,
      env.SSL_CERT_FILE,
      env.CURL_CA_BUNDLE,
      env.REQUESTS_CA_BUNDLE,
      env.NODE_EXTRA_CA_CERTS,
    ]),
  ].map(read);
  const all = write('all.pem', [...own, ...rootCertificates, certificate].join('\n'));
  return {
    CODEX_CA_CERTIFICATE: all,
    SSL_CERT_FILE: all,
    CURL_CA_BUNDLE: all,
    REQUESTS_CA_BUNDLE: all,
    // Node adds these to the ones it knows.
    NODE_EXTRA_CA_CERTS: write('extra.pem', read(env.NODE_EXTRA_CA_CERTS) + certificate),
  };
}

export async function runContained(words: string[], options: ContainOptions): Promise<number> {
  const { say, agent } = options;
  if (process.env.HTTPS_PROXY || process.env.https_proxy)
    throw new Error('--contain cannot go through another proxy yet: HTTPS_PROXY is set');
  const project = realpathSync(findProject(process.cwd()));
  const guard = await Guard.open(project);
  // Not writable from inside: a program could otherwise answer in place of the broker.
  const own = realpathSync(mkdtempSync(join(tmpdir(), 'hkb-')));
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'hkt-')));
  const session = randomUUID();
  let egress: Egress | null = null;
  let broker: Broker | null = null;
  try {
    const { policy } = activePolicy(guard.store);
    const input = {
      project,
      hawkeyeHome: guard.store.home,
      socket: join(own, 's'),
      temp,
      write: policy.contain.write,
      secrets: policy.contain.secrets,
    };
    const profile = agentProfile(input);
    const forbidden = join(own, 'probe');
    writeFileSync(forbidden, 'probe');
    // The real rules, plus one file that must be unreadable whatever this machine contains.
    checkSandbox(`${profile}\n(deny file-read* (literal "${forbidden}"))`, forbidden);

    const profileFile = join(own, 'tool.sb');
    writeFileSync(profileFile, toolProfile(input), { mode: 0o600 });
    broker = new Broker({
      guard,
      env: { ...process.env },
      project,
      socket: input.socket,
      toolProfile: profileFile,
      agent,
      session,
      writable: writableRoots(input),
    });
    await broker.listen();
    egress = new Egress(guard, { agent, session }, options.look ? { look: options.look } : {});
    const proxy = `http://127.0.0.1:${await egress.listen()}`;

    const env: NodeJS.ProcessEnv = {};
    for (const [name, value] of Object.entries(process.env))
      if (!REMOVED.test(name)) env[name] = value;
    const left = Object.keys(env).filter((name) => CREDENTIAL.test(name));
    Object.assign(env, {
      PATH: governedPath(),
      TMPDIR: temp,
      HAWKEYE_AGENT: agent,
      HAWKEYE_SESSION: session,
      HAWKEYE_BROKER: input.socket,
      HAWKEYE_BROKER_TOKEN: broker.token,
      ...(options.intent ? { HAWKEYE_INTENT: options.intent } : {}),
      HTTP_PROXY: proxy,
      HTTPS_PROXY: proxy,
      http_proxy: proxy,
      https_proxy: proxy,
      NO_PROXY: 'localhost,127.0.0.1,::1',
      no_proxy: 'localhost,127.0.0.1,::1',
      // Node only follows the variables above when it is told to.
      NODE_USE_ENV_PROXY: '1',
      // `own` can be read from inside, not written. It holds no key.
      ...(egress.window ? trust(egress.window.authority.certificate, own) : {}),
    });
    guard.store.append({
      kind: 'policy',
      actor: 'hawkeye',
      agent,
      session,
      project,
      tool: 'contain',
      action: words[0]!,
      reason: 'Contained session started',
      detail: { hosts: policy.contain.hosts.length, mode: policy.mode },
    });
    say(`Contained in ${project}. Shims: ${realPath(shimDirectory())}`);
    if (policy.mode === 'observe')
      say('The policy only observes: other hosts are recorded, not blocked. Files are protected.');
    const { codeOnlyTo } = policy.contain;
    if (codeOnlyTo.length > 0 && !options.look)
      say(`Hawkeye reads what goes to the hosts of: ${codeOnlyTo.join(', ')}`);
    if (left.length > 0) say(`Still visible to the agent: ${left.join(', ')}`);

    return await perform(SANDBOX, ['-p', profile, ...words], undefined, env);
  } finally {
    egress?.close();
    broker?.close();
    guard.close();
    for (const folder of [own, temp]) rmSync(folder, { recursive: true, force: true });
  }
}
