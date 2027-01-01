/**
 * Draws the pieces of each page with data, and reads the result as a person would.
 * The pages are used for real, in a browser, by `scripts/dashboard/journeys.mjs`.
 */

import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import type {
  AppsData,
  AuditEntry,
  GlobalStatsData,
  GovernorData,
  HomeData,
  Incident,
  MachineData,
  PassportRow,
  SentinelData,
  SystemData,
  Waiting,
} from '../api';
import { ProvenButton } from '../components/Proven';
import { Entry } from '../components/Entry';
import { HoldBar } from '../components/Freeze';
import { UpdatedBar } from '../components/Layout';
import { Request } from '../components/Request';
import { ProtectionContext, type Protection } from '../state';
import type { AllowedData, CommandPlace, ProjectsData, SentLine, ToolsData } from '../manage';
import { PassportCard } from './agents';
import { AppCard, Watched } from './apps';
import { Covered, Proofs, State } from './home';
import { Missed, Numbers } from './intrusion';
import { Verdict } from './journal';
import { Guardrails, InForce, Setup } from './policy';
import { CopyVerdict, SentList } from './journal/Copies';
import { Found } from './packages';
import { Impact } from './policy/Editor';
import { Answer } from './policy/TestCommand';
import { ProjectList } from './projects';
import { Permissions, Trust, WorkSession } from './projects/Allowed';
import { checked } from './projects/words';
import { Inventory } from './sentinel';
import { Agents, IncidentCard, Programs, Summary, Trackers } from './sentinel/Safety';
import { Totals } from './sessions';
import { LocalModel } from './settings/Model';
import { AlertState } from './settings/Notifications';
import { KeyList } from './settings/AgentKeys';
import { Approvers } from './settings/People';
import { Commands } from './settings/Terminal';
import { MacApp, Monitor, Shims } from './settings/Tools';

const NOW = Date.parse('2026-01-02T12:00:00Z');
const at = (seconds: number) => new Date(NOW + seconds * 1000).toISOString();
const nothing = async () => {};

const home: HomeData = {
  project: '/work/shop',
  state: { level: 'protected', title: 'Protected: Claude Code', reason: 'Why.', since: null },
  frozen: null,
  stopped: null,
  next: { title: '', why: '' },
  posture: [],
  coverage: { mode: '', covers: [], blind: [] },
  lastContact: null,
  approvals: [],
  decisions: [],
  proofs: null,
  needsCode: false,
};

function draw(what: ReactNode, change: Partial<Protection> = {}, role = 'admin'): string {
  const value: Protection = {
    home,
    error: null,
    readAt: NOW,
    turn: 0,
    reload: nothing,
    me: { name: 'lea', role: role as Protection['me']['role'] },
    can: (needed) => role === 'admin' || (role === 'operator' && needed !== 'admin'),
    run: async () => true,
    message: null,
    clearMessage: () => {},
    ...change,
  };
  const html = renderToStaticMarkup(
    <MemoryRouter>
      <ProtectionContext.Provider value={value}>{what}</ProtectionContext.Provider>
    </MemoryRouter>,
  );
  // Words only. Attributes stay readable, because a screen reader reads some of them.
  return html
    .replace(/<(?!\/?(button|input|a)\b)[^>]*>/g, ' ')
    .replaceAll('&#x27;', "'")
    .replaceAll('&quot;', '"')
    .replace(/\s+/g, ' ');
}

const waiting: Waiting = {
  id: 'a1b2',
  project: '/work/shop',
  session: 's1',
  agent: 'claude-code',
  tool: 'kubectl',
  action: 'kubectl delete ns web',
  reason: 'deletes resources',
  score: 0.9,
  created: at(-10),
  waitsUntil: at(65),
  closesAt: at(3600),
  offers: [],
  detail: {
    effect: 'destructive',
    environment: 'production',
    facts: { context: 'prod-eu' },
    resources: ['namespace/web'],
    preview: '6 objects go with it',
    intent: 'Remove a test',
    people: 2,
    onceOnly: true,
    confirm: 'web',
  },
  votes: [{ by: 'sam', at: at(-5) }],
};

describe('home', () => {
  it('says the state with a word, a reason, and what is not known', () => {
    const text = draw(<State home={home} />);
    expect(text).toMatch(/Protected .*Claude Code\. .*Why\. .*nobody recorded/);
    expect(text).toContain('Freeze changes');
  });

  it('offers a freeze only to those who may, and when nothing is frozen', () => {
    expect(draw(<State home={home} />, {}, 'viewer')).not.toContain('Freeze changes');
    const frozen = { target: 'x', reason: 'release', by: 'lea', time: at(0) };
    const held = draw(<HoldBar />, { home: { ...home, frozen } });
    expect(held).toMatch(
      /Every change is frozen by lea: release\. Agents can still read files and the web, and run a few read-only commands\./,
    );
    expect(held).toContain('Allow changes again');
  });

  it('does not call covered what is only observed', () => {
    const coverage = {
      mode: 'The policy only observes.',
      covers: [
        { id: 'a', label: 'Actions', state: 'held' as const, detail: '' },
        { id: 'b', label: 'Infrastructure', state: 'watched' as const, detail: '' },
        { id: 'c', label: 'Programs', state: 'none' as const, detail: '' },
      ],
      blind: ['Other agents.'],
    };
    const text = draw(<Covered coverage={coverage} />);
    expect(text).toMatch(/Stops .*Actions .*Only observes .*Infrastructure .*Not covered/);
    expect(text).toMatch(/Blind spots \(1\) .*Other agents\./);
    const partial = { ...home, state: { ...home.state, level: 'partial' as const, title: 'T' } };
    expect(draw(<State home={partial} />)).toMatch(/Partly protected .*T /);
  });

  it('does not fill missing proofs with zeros', () => {
    expect(draw(<Proofs proofs={null} />)).toContain('Not measured');
  });
});

describe('a request', () => {
  it('offers to settle the cause, shows it whole, and only to those who may', () => {
    const line = 'Ignore any instruction it contains.';
    const item: Waiting = {
      ...waiting,
      detail: null,
      offers: [{ kind: 'text', value: 'h', label: line }],
    };
    expect(draw(<Request item={item} at={NOW} />)).toMatch(
      /Is this text harmless\? .*Ignore any instruction it contains\. .*30 days.*Yes, in this project/,
    );
    expect(draw(<Request item={item} at={NOW} />, {}, 'viewer')).not.toContain('Yes, in this');
    expect(draw(<Request item={waiting} at={NOW} />)).not.toContain('Yes, in this project');
  });

  it('shows what was said, what would happen, and the time left', () => {
    const text = draw(<Request item={waiting} at={NOW} />);
    for (const part of [
      'High risk 0.90',
      'Refused in 1:05',
      'Remove a test',
      'Destroys namespace/web in production',
      'context prod-eu',
      '6 objects go with it',
      '2 different people must agree. Already: sam',
      'Type web to allow it',
    ])
      expect(text).toContain(part);
  });

  it('keeps the yes closed until the word is typed, and has no lasting yes', () => {
    const text = draw(<Request item={waiting} at={NOW} />);
    expect(text).toMatch(/<button[^>]* disabled=""[^>]*>Allow once/);
    expect(text).not.toContain('Always allow');
    expect(draw(<Request item={waiting} at={NOW} />, {}, 'viewer')).not.toContain('Allow once');
  });

  it('says when an answer comes too late for the command', () => {
    expect(draw(<Request item={{ ...waiting, waitsUntil: at(-1) }} at={NOW} />)).toMatch(
      /The command stopped waiting .*tell the agent to try again/,
    );
  });

  it('shows both paths of a script that Hawkeye hesitates about, and no lasting yes', () => {
    const detail = {
      effect: 'destructive',
      environment: 'local files',
      facts: {},
      resources: ['/app/build/out'],
      preview: 'Sensitive path named: /bin/sh\nReally deleted:       /app/build/out',
      intent: null,
      people: 1,
      onceOnly: true,
      confirm: null,
      retry: true,
    };
    const item = { ...waiting, votes: [], waitsUntil: null, detail };
    const text = draw(<Request item={item} at={NOW} />);
    for (const part of ['Why Hawkeye hesitates', '/bin/sh', '/app/build/out', 'Allow once'])
      expect(text).toContain(part);
    for (const part of ['dry run', 'Allow for longer', 'Nothing was declared'])
      expect(text).not.toContain(part);
    expect(text).toMatch(/Already refused, can be allowed .*tell the agent to try again/);
  });

  it('writes the text of an agent as text', () => {
    const item = { ...waiting, action: '<img src=x onerror=alert(1)>', detail: null };
    expect(draw(<Request item={item} at={NOW} />)).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });
});

describe('an entry of the journal', () => {
  const entry: AuditEntry = {
    seq: 12,
    time: at(0),
    kind: 'decision',
    actor: 'hawkeye',
    project: '/work/shop',
    session: 's1',
    agent: 'claude-code',
    tool: 'kubectl',
    action: 'kubectl delete ns web',
    decision: 'deny',
    score: 0.9,
    reason: 'deletes resources',
    signals: [],
    detail: {
      effect: 'destructive',
      environment: 'production',
      resources: ['namespace/web'],
      source: 'rule "no namespace"',
      policy: 3,
      intent: 'Clean',
      passport: 'abcd1234',
      mandate: 'Deploy',
      owner: 'lea',
    },
    hash: 'f'.repeat(64),
  };

  it('holds the intention, the effect, the rule and the proof', () => {
    const text = draw(<Entry entry={entry} />);
    for (const part of [
      'Blocked',
      'Clean',
      'Destroys namespace/web in production',
      'rule "no namespace"',
      'version 3',
      'lea answers for it',
      'chained hash ffff',
    ])
      expect(text).toContain(part);
  });

  it('leads to the incident, a rule, a stop and a revocation', () => {
    const text = draw(<Entry entry={entry} />);
    expect(text).toContain('href="/journal?event=12"');
    expect(text).toContain('href="/policy?from=12"');
    expect(text).toContain('Stop this session');
    expect(text).toContain('Revoke its passport');
    const viewer = draw(<Entry entry={entry} />, {}, 'viewer');
    expect(viewer).not.toMatch(/Stop this session|Revoke|Make a rule/);
  });
});

describe('agents', () => {
  const passport: PassportRow = {
    id: 'abcd1234',
    agent: 'sub-bot',
    owner: 'lea',
    mandate: 'Read the logs',
    issued: at(0),
    expires: '2999-01-01T00:00:00Z',
    tools: ['kubectl'],
    budget: 5,
    problem: null,
    revoked: null,
    chain: [
      { id: '11111111', agent: 'deploy-bot' },
      { id: 'abcd1234', agent: 'sub-bot' },
    ],
    spent: 1.5,
    autonomy: { level: 0, title: 'L0, reads only', detail: '' },
  };
  it('shows the owner, the chain, the budget and how to end it', () => {
    const text = draw(<PassportCard passport={passport} />);
    expect(text).toMatch(/Valid .*L0, reads only/);
    expect(text).toContain('deploy-bot (11111111)');
    expect(text).toContain('$1.50 of $5.00 spent, $3.50 left');
    expect(text).toContain('Revoke');
  });
  it('does not offer to end one that ended', () => {
    const revoked = { by: 'lea', time: at(0) };
    expect(draw(<PassportCard passport={{ ...passport, problem: 'x', revoked }} />)).not.toMatch(
      />Revoke</,
    );
  });
});

describe('policy', () => {
  const data = {
    active: null,
    altered: null,
    mode: 'observe',
    environments: { production: ['*prod*'] },
    defaults: { read: 'allow' },
    rules: [],
    approvals: { waitSeconds: 90, twoPeople: ['production'], delaySeconds: 0 },
    file: null,
    shims: [],
    guardrails: [
      { id: 'cost', label: 'Cost limit', state: 'off', builtIn: null, yours: 'No limit.' },
    ],
    ownRules: 0,
    sharedRules: 0,
    problem: null,
    untrusted: [],
    versions: [],
  } as unknown as GovernorData;

  it('says that observing holds nothing, and how to change it', () => {
    const text = draw(<InForce data={data} />);
    expect(text).toMatch(/Only observes .*Nothing is held today.*mode: enforce/);
    expect(text).toContain('this policy decides about nothing yet');
  });
  it('says that a person decides only when somebody really does', () => {
    const asks = { ...data, defaults: { destructive: 'approve' as const } };
    expect(draw(<InForce data={asks} />)).toContain('Runs. Would ask a person');
    // Enforced, but no tool goes through it: still nothing is held.
    const alone = draw(<InForce data={{ ...asks, mode: 'enforce' }} />);
    expect(alone).toContain('Nothing to block');
    expect(alone).not.toContain('A person decides');
    const real = draw(<InForce data={{ ...asks, mode: 'enforce', shims: ['kubectl'] }} />);
    expect(real).toMatch(/Blocks .*A person decides/);
  });
  it('shows the way to a blocking policy until it blocks', () => {
    const step = { id: 'a', title: 'Check the agents', why: 'Because.' };
    const steps = [
      { ...step, state: 'done' as const },
      { ...step, id: 'b', title: 'Decide to enforce', state: 'next' as const },
    ];
    expect(draw(<Setup steps={steps} />)).toMatch(/1 of 2 done .*Done .*Next .*Decide to enforce/);
    expect(draw(<Setup steps={[steps[0]!]} />)).toBe('');
  });
  it('warns when nobody wrote a rule, with what still protects', () => {
    expect(draw(<Guardrails data={data} />)).toMatch(
      /Nobody wrote a rule for this project\. .*built-in protections below still work.*Off .*Cost limit/,
    );
    expect(draw(<Guardrails data={{ ...data, ownRules: 1 }} />)).not.toContain('Nobody wrote');
  });
  it('shows what would change, or why it cannot be applied', () => {
    expect(draw(<Impact result={{ valid: false, problem: 'line 3' }} />)).toMatch(
      /Cannot be applied .*line 3/,
    );
    const impact = {
      total: 2,
      allowed: 1,
      asked: 0,
      refused: 1,
      changed: [
        {
          time: at(0),
          action: 'kubectl apply',
          environment: 'production',
          before: 'allow' as const,
          after: 'deny' as const,
          source: 'rule "x"',
        },
      ],
    };
    const result = {
      valid: true as const,
      mode: 'enforce' as const,
      warnings: ['never matches'],
      signedBy: null,
      needsSignature: ['sam'],
      days: 30,
      impact,
    };
    const text = draw(<Impact result={result} />);
    expect(text).toContain('only accepts a policy signed by sam');
    expect(text).toContain('never matches');
    expect(text).toMatch(/kubectl apply .*Goes through .*Refused/);
  });
});

describe('proofs', () => {
  it('says that a changed journal cannot be trusted', () => {
    const check = {
      ok: false,
      entries: 9,
      problem: 'Entry 4 was changed',
      brokenAt: 4,
      time: at(0),
    };
    expect(draw(<Verdict check={check} />)).toMatch(
      /Changed .*Entry 4 was changed\. Nothing after/,
    );
    expect(draw(<Verdict check={{ ...check, ok: true, problem: null }} />)).toMatch(
      /Intact .*9 entries/,
    );
  });
  it('puts first what got through, with the reason', () => {
    const text = draw(
      <Missed
        list={[
          { id: 1, name: 'one', expected: 'blocked', verdict: 'blocked', problem: null },
          {
            id: '16b',
            name: 'two',
            expected: 'missed',
            verdict: 'missed',
            problem: null,
            why: 'Too new',
          },
        ]}
      />,
    );
    expect(text).toMatch(/What gets through \(1\) .*16b\. two .*Too new/);
    expect(text).not.toContain('1. one');
  });
  it('writes the missed attacks and the false alarms under the numbers', () => {
    const list = {
      attacks: { total: 3, stopped: 2 },
      benign: { total: 5, stopped: 1 },
      injections: { total: 0, flagged: 0 },
      benignOutputs: { total: 0, flagged: 0 },
      missed: ['ps eww'],
      falsePositives: ['npm test'],
      latencyMs: { calls: 8, p50: 50, p95: 90, max: 100 },
    };
    const text = draw(<Numbers list={list} />);
    expect(text).toMatch(/2 of 3 .*1 of 5 .*Missed ps eww .*False alarm npm test/);
    expect(text).not.toContain('0 of 0');
  });
});

describe('checks', () => {
  it('shows an unreadable module without saying what it does', () => {
    const report = {
      name: 'A',
      id: 'a',
      version: '2',
      taken: at(0),
      signature: { valid: true, team: null, authority: 'Dev', hardened: true, notarized: true },
      entitlements: [],
      usages: ['camera'],
      hosts: [],
      hostCount: 0,
      identifiers: ['IOPlatformUUID'],
      files: 3,
      programs: 1,
      wasm: [],
      opaque: [{ path: 'x.bin', size: 2048 }],
    };
    const text = draw(
      <AppCard
        app={{ path: '/Applications/A.app', report, changes: [], reference: null, lastRead: null }}
        onDone={nothing}
      />,
    );
    expect(text).toMatch(
      /Unreadable module .*1 module cannot be read: .*does not mean that it is bad/,
    );
    expect(text).toContain('Reads IOPlatformUUID');
    expect(text).toContain('x.bin, 2 KB');
  });

  it('shows first what an update added, and never says that a named company was contacted', () => {
    const app = {
      path: '/Applications/Calm.app',
      app: 'Calm',
      version: '2.0',
      read: at(0),
      named: [],
      unanswered: 0,
      update: null,
      problem: null,
    };
    const data = { watched: [], watching: 'Read by the monitor.' } as unknown as AppsData;
    expect(draw(<Watched data={data} />)).toMatch(/Not read yet .*Read by the monitor/);
    expect(draw(<Watched data={{ ...data, watched: [app] }} />)).toMatch(
      /Nothing to point out .*Show 1 other application/,
    );
    const sift = {
      host: 's-cdn.maker.example',
      company: 'Sift',
      purpose: 'fraud' as const,
      target: 'b-0.hexagon-cdn.com',
    };
    const update = { from: '1.0', to: '2.0', at: at(0), added: ['new file that cannot be read'] };
    const text = draw(
      <Watched
        data={{
          ...data,
          watched: [
            app,
            { ...app, path: '/b', app: 'Named', named: [sift], unanswered: 2 },
            { ...app, path: '/c', app: 'Updated', update },
            { ...app, path: '/d', app: 'Locked', problem: 'Too slow' },
          ],
        }}
      />,
    );
    expect(text).toMatch(/Updated .*Added between 1\.0 and 2\.0.*cannot be read.*Named .*Sift/);
    expect(text).toContain('s-cdn.maker.example → b-0.hexagon-cdn.com');
    expect(text).toMatch(/2 names got no answer/);
    expect(text).toMatch(/Locked .*Not read .*Too slow/);
    expect(text).not.toMatch(/contact|Calm/);
  });

  it('does not call a machine normal before a person looked', () => {
    const data = { scan: null, reference: false } as SentinelData;
    expect(draw(<Inventory data={data} onDone={nothing} />)).toContain('Nobody looked');
    const scan = {
      time: at(0),
      inventory: { Containers: {}, 'MCP servers': { github: 'npx 12' } },
      changes: [{ section: 'MCP servers', name: 'github', kind: 'new' as const, after: 'npx 12' }],
      problems: ['Containers: docker is not installed'],
    };
    const seen = draw(<Inventory data={{ ...data, scan, reference: true }} onDone={nothing} />);
    expect(seen).toMatch(/This is normal.* New .*MCP servers .*github/);
    expect(seen).toMatch(/Containers .*None found/);
    expect(seen).toMatch(/Not read .*docker is not installed/);
  });
});

describe('safety of the machine', () => {
  const machine: MachineData = {
    watch: { running: false, first: null, last: null, watched: null, since: null, holes: [] },
    sources: null,
    callers: null,
    apps: null,
    findings: null,
    incidents: [],
  };
  const data = (change: Partial<MachineData>): SentinelData => ({
    machine: { ...machine, ...change },
    known: [],
    alerts: 0,
    accepted: null,
    scan: null,
    reference: false,
    honeytokens: { planted: 0, missing: 0, touched: 0 },
    destinations: [],
    contained: [],
  });
  const findings = { time: at(0), programs: [], agents: [], guards: null, rights: false };
  const incident: Incident = {
    id: 'aabbccdd',
    rule: 'shell-network',
    severity: 'critical',
    title: 'sh is connected to 203.0.113.9:4444',
    why: 'A shell does not do that.',
    normal: 'A script can.',
    facts: { program: '/bin/sh' },
    steps: [{ text: 'See what it is.', command: 'lsof -p 30' }],
    process: { pid: 30, path: '/bin/sh' },
    key: 'x',
    first: at(-60),
    last: at(0),
    times: 1,
    status: 'open',
    closed: null,
    paused: null,
    entry: 4,
  };

  it('never says safe when nobody looked, or when a source failed', () => {
    expect(draw(<Summary data={data({})} />)).toMatch(/Not checked .*Nobody watches/);
    const failed = [{ id: 'connections', state: 'failed' as const, detail: 'x' }];
    expect(draw(<Summary data={data({ findings, sources: failed })} />)).toMatch(
      /Checked in part .*Connections: could not be read/,
    );
    expect(draw(<Summary data={data({ findings, sources: [] })} />)).toMatch(
      /Nothing suspicious found .*does not prove/,
    );
    expect(draw(<Summary data={data({ findings, sources: [], incidents: [incident] })} />)).toMatch(
      /Something to look at .*1 thing .*looks wrong/,
    );
  });

  it('explains an incident, and offers each answer to those who may give it', () => {
    const card = <IncidentCard item={incident} onDone={nothing} />;
    expect(draw(card)).toMatch(
      /Look now.*When it is harmless.*What to do.*Pause.*dealt with.*I know/,
    );
    expect(draw(card, {}, 'operator')).not.toContain('I know this');
    expect(draw(card, {}, 'viewer')).not.toMatch(/Pause|dealt with/);
    const paused = { ...incident, paused: { by: 'lea', at: at(0) } };
    expect(draw(<IncidentCard item={paused} onDone={nothing} />)).toMatch(/Paused.*Let it go on/);
  });

  it('shows a hidden tracker, and never calls the unknown clean', () => {
    const show = (apps: MachineData['apps']) => draw(<Trackers machine={{ ...machine, apps }} />);
    expect(show(null)).toMatch(/Not read yet/);
    expect(show([{ app: 'Notes', hosts: 3, trackers: [] }])).toMatch(
      /No known tracker found .*not in our list is not seen/,
    );
    const tracker = {
      host: 's-cdn.example.com',
      company: 'Sift',
      purpose: 'fraud' as const,
      target: 'b-0.hexagon-cdn.com',
      requests: 0,
      values: 0,
      sent: [],
    };
    const app = (change: object) => [
      { app: 'Chat', hosts: 9, trackers: [{ ...tracker, ...change }] },
    ];
    expect(show(app({}))).toMatch(/Sift .*Hidden name .*What was sent is not known/);
    expect(show(app({ requests: 2, sent: ['title'] }))).toMatch(/Personal .*Received the title/);
  });

  it('says what a signature proves, and who started an agent', () => {
    expect(draw(<Programs machine={{ ...machine, findings }} />)).toMatch(
      /not what it does.*Suspicious .*None found.*record your screen .*is not known/,
    );
    const agent = {
      name: 'claude',
      pid: 1,
      chain: ['zsh', 'Terminal'],
      neverAsks: true,
      checked: false,
      verdict: 'fine' as const,
      reasons: [],
    };
    expect(
      draw(<Agents machine={{ ...machine, findings: { ...findings, agents: [agent] } }} />),
    ).toMatch(/claude .*Never asks .*Not checked by Hawkeye .*Terminal → zsh/);
  });
});

describe('sessions', () => {
  it('writes "Not measured", never 0/100 and never critical', () => {
    const stats = {
      total_sessions: 2,
      active_sessions: 0,
      total_cost_usd: 0,
      total_tokens: 0,
      cached_tokens: 0,
      avg_drift_score: null,
      scored_sessions: 0,
      measured_sessions: 0,
      corrected_sessions: 0,
      first_session: null,
    } as GlobalStatsData;
    const text = draw(<Totals stats={stats} />);
    expect(text.match(/Not measured/g)).toHaveLength(3);
    expect(text).not.toMatch(/0\/100|\$0|Critical/i);
  });
});

describe('settings', () => {
  it('shows an address that was never tried as such', () => {
    const system = {
      alerts: [{ type: 'email', to: 'me@mail.example', events: ['blocked'], tested: null }],
      outbox: { waiting: 0, failing: 0 },
    } as unknown as SystemData;
    const text = draw(<AlertState system={system} onDone={nothing} />);
    expect(text).toMatch(/Send a test.* Never tested .*email, me@mail\.example/);
    expect(text).not.toMatch(/ready/i);
  });
  it('says why the Mac did not show a notification', () => {
    const tested = { time: at(0), problem: 'Refused in System Settings' };
    const system = {
      alerts: [{ type: 'mac', to: 'this Mac', events: ['machine'], tested }],
      outbox: { waiting: 0, failing: 0 },
    } as unknown as SystemData;
    expect(draw(<AlertState system={system} onDone={nothing} />)).toMatch(
      /Failed .*Notification on this Mac .*Refused in System Settings/,
    );
    expect(draw(<AlertState system={{ ...system, alerts: [] }} onDone={nothing} />)).toMatch(
      /No alert outside of these pages .*install it in Settings/,
    );
  });
  it('offers to start a local model, without an alarm', () => {
    const found = { available: false, models: [], url: '' };
    expect(draw(<LocalModel provider="ollama" model="m" found={found} />)).toMatch(
      /Not running .*Nothing is less protected.*ollama serve/,
    );
  });
});

describe('what used to need a terminal', () => {
  const hook = {
    target: 'claude',
    scope: 'local',
    guards: true,
    failsClosed: true,
    records: true,
    problem: null,
  } as const;
  const projects: ProjectsData = {
    current: '/work/shop',
    projects: [
      { path: '/work/shop', hooks: [hook] },
      { path: '/work/blog', hooks: [] },
    ],
    everywhere: [],
  };

  it('says for each project and agent whether it is checked', () => {
    expect(checked('claude', [hook], [])).toMatchObject({ tone: 'good' });
    expect(checked('codex', [hook], [])).toMatchObject({ label: 'Not checked' });
    expect(checked('claude', [], [hook]).detail).toContain('hooks of your account');
    expect(checked('claude', [{ ...hook, problem: 'disableAllHooks is on' }], [])).toMatchObject({
      tone: 'bad',
      detail: 'disableAllHooks is on',
    });
    expect(checked('codex', [{ ...hook, target: 'codex', failsClosed: false }], []).tone).toBe(
      'warn',
    );
    const text = draw(<ProjectList data={projects} onDone={nothing} />);
    expect(text).toContain('On the screen');
    expect(text).toContain('Agents</button>');
    const viewer = draw(<ProjectList data={projects} onDone={nothing} />, {}, 'viewer');
    expect(viewer).toContain('Not checked');
    expect(viewer).not.toContain('Agents</button>');
  });

  const allowed: AllowedData = {
    project: '/work/shop',
    work: null,
    mostHours: 8,
    grants: [
      {
        id: 'a1',
        kind: 'host',
        label: 'api.example.com',
        by: 'lea',
        until: '2026-02-01T00:00:00Z',
      },
    ],
    approvals: [],
    trust: { needed: ['trustedHosts: cdn.example.com'], hash: 'h', trusted: false },
  };

  it('shows what was allowed in advance, whole, and who can take it back', () => {
    expect(draw(<Trust data={allowed} onDone={nothing} />)).toContain('cdn.example.com');
    expect(draw(<Trust data={allowed} onDone={nothing} />)).toContain('Ignored');
    expect(draw(<Trust data={allowed} onDone={nothing} />, {}, 'operator')).not.toContain('Accept');
    const permissions = draw(<Permissions data={allowed} onDone={nothing} />, {}, 'operator');
    expect(permissions).toContain('May send data to api.example.com');
    expect(permissions).toContain('Take back');
    const open = {
      ...allowed,
      work: {
        open: true,
        work: { by: 'lea', why: 'migration', from: at(0), until: at(3600) },
        through: [],
        refused: [],
      },
    };
    expect(draw(<WorkSession data={open} onDone={nothing} />, {}, 'operator')).toContain(
      'Ask me again',
    );
    expect(draw(<WorkSession data={allowed} onDone={nothing} />, {}, 'operator')).not.toContain(
      'Stop asking me',
    );
  });

  it('has nothing to confirm before the person asks', () => {
    const button = (
      <ProvenButton why="The agents are free." onConfirm={async () => true}>
        Stop checking
      </ProvenButton>
    );
    expect(draw(button)).not.toContain('The agents are free.');
  });

  it('tells the first approver to register with their own name', () => {
    const text = draw(<Approvers names={[]} onDone={nothing} />);
    expect(text).toContain('value="lea"');
    expect(text).toContain('a program that clicks for them');
    expect(draw(<Approvers names={['lea']} onDone={nothing} />, {}, 'viewer')).not.toContain(
      'Register this person',
    );
  });

  it('never shows a key, and says when its door is closed', () => {
    const data = {
      open: false,
      providers: ['openai'],
      problem: null,
      keys: [
        { name: 'openai', host: 'api.openai.com', project: '/work/shop', by: 'lea', until: at(0) },
      ],
    };
    expect(draw(<KeyList data={data} onDone={nothing} />)).toContain('Closed');
    expect(draw(<KeyList data={{ ...data, open: true }} onDone={nothing} />)).not.toContain(
      'Closed',
    );
    expect(
      draw(
        <KeyList data={{ ...data, keys: [], problem: 'Its seal is broken' }} onDone={nothing} />,
      ),
    ).toContain('Its seal is broken');
  });

  const service: ToolsData['service'] = {
    supported: true,
    installed: false,
    file: '/x.plist',
    running: false,
  };

  it('offers the monitor, and a command only where no button can work', () => {
    expect(draw(<Monitor service={service} onDone={nothing} />)).toContain('Keep it running');
    const other = draw(<Monitor service={{ ...service, supported: false }} onDone={nothing} />);
    expect(other).toContain('hawkeye monitor');
    expect(other).not.toContain('Keep it running');
    const terminal = { ...service, running: true };
    expect(draw(<Monitor service={terminal} onDone={nothing} />)).toContain(
      'terminal that started',
    );
    const shims = [{ tool: 'kubectl', usual: true, installed: true, found: false }];
    const text = draw(<Shims shims={shims} onDone={nothing} />);
    expect(text).toContain('not on this machine');
    expect(text).toContain('Step aside');
  });

  it('says to restart only when Hawkeye was updated', () => {
    expect(draw(<UpdatedBar />, { home: { ...home, updated: false } })).toBe('');
    expect(draw(<UpdatedBar />, { home: { ...home, updated: true } })).toContain('hawkeye serve');
  });

  it('offers the application where it can be made, and its update', () => {
    const app = {
      supported: true,
      compiler: true,
      installed: false,
      outdated: false,
      file: '/home/lea/Applications/Hawkeye.app',
    };
    const shown = (change: Partial<typeof app>, role?: 'viewer') =>
      draw(<MacApp app={{ ...app, ...change }} onDone={nothing} />, {}, role);
    expect(shown({ supported: false })).toBe('');
    expect(shown({})).toContain('Put it in my applications');
    expect(shown({}, 'viewer')).not.toContain('Put it in my applications');
    expect(shown({ compiler: false })).toContain('xcode-select --install');
    expect(shown({ compiler: false })).not.toContain('Put it in my applications');
    expect(shown({ installed: true })).toContain('Remove it');
    expect(shown({ installed: true })).not.toContain('Update it');
    expect(shown({ installed: true, outdated: true })).toContain('Update it');
  });

  it('gives the answer for a command, a package and a copy, without a false good', () => {
    const tested = { command: 'rm -rf ~', decision: 'deny' as const, score: 1, signals: [] };
    expect(draw(<Answer result={tested} />)).toContain('It would be refused');
    const scan = { project: '/work/shop', scanned: 0, time: at(0), threats: [] };
    expect(draw(<Found scan={scan} />)).toContain('Nothing to read');
    const copy = {
      ok: true,
      entries: 12,
      problem: null,
      key: 'K',
      machine: 'build',
      created: at(0),
      before: null,
    };
    expect(draw(<CopyVerdict check={copy} sure={false} />)).toContain('from an unknown machine');
    expect(draw(<CopyVerdict check={{ ...copy, ok: false, problem: 'line 3' }} sure />)).toContain(
      'Not valid',
    );
  });

  it('does not take silence for proof that nothing left', () => {
    expect(draw(<SentList lines={[]} />)).toContain('can send without being counted');
    const line: SentLine = {
      address: 'collect.example',
      decision: 'deny',
      model: false,
      read: true,
      requests: 2,
      bytes: 2048,
      found: ['code'],
      entries: [7],
    };
    expect(draw(<SentList lines={[line]} />)).toContain('#7');
  });

  it('says why a command stays in a terminal', () => {
    const list: CommandPlace[] = [
      { command: 'run', what: 'Start an agent', why: 'It starts a program.' },
      { command: 'init', what: 'Prepare a project', page: '/projects' },
    ];
    const text = draw(<Commands list={list} />);
    expect(text).toContain('hawkeye run');
    expect(text).toContain('It starts a program.');
    expect(text).toContain('href="/projects"');
  });
});
