/**
 * Draws the pieces of each page with data, and reads the result as a person would.
 * The pages are used for real, in a browser, by `scripts/dashboard/journeys.mjs`.
 */

import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import type {
  AuditEntry,
  GlobalStatsData,
  GuardrailsData,
  HomeData,
  SystemData,
  Waiting,
} from '../api';
import { Entry } from '../components/Entry';
import { HoldBar } from '../components/Freeze';
import { Request } from '../components/Request';
import { ProtectionContext, type Protection } from '../state';
import { Protections, State } from './home';
import { Verdict } from './journal';
import { Totals } from './sessions';
import { Guardrails } from './settings/Guardrails';
import { LocalModel } from './settings/Model';
import { AlertState } from './settings/Notifications';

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
  limits: [],
  approvals: [],
  decisions: [],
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
  tool: 'Bash',
  action: 'git push --force',
  reason: 'Rewrites the history that others use',
  score: 0.9,
  created: at(-10),
  closesAt: at(3590),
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

  it('says what is not covered beside what is', () => {
    const items = [
      {
        id: 'a',
        label: 'Agents checked',
        state: 'partial' as const,
        detail: '',
        gap: 'Not Codex.',
      },
      { id: 'b', label: 'Honeytokens', state: 'off' as const, detail: '' },
    ];
    const text = draw(<Protections items={items} limits={['A program once it runs.']} />);
    expect(text).toMatch(/0 of 2 on .*Agents checked .*Not Codex\. .*Honeytokens .*Off/);
    expect(text).toMatch(/Never checked, whatever the settings .*A program once it runs\./);
    const partial = { ...home, state: { ...home.state, level: 'partial' as const, title: 'T' } };
    expect(draw(<State home={partial} />)).toMatch(/Partly protected .*T /);
  });
});

describe('a request', () => {
  it('shows why, the risk, the command and the time left', () => {
    const text = draw(<Request item={waiting} at={NOW} />);
    for (const part of [
      'Rewrites the history that others use',
      'High risk 0.90',
      'git push --force',
      'tell the agent to try again',
      'Allow for longer',
    ])
      expect(text).toContain(part);
    expect(text).toMatch(/Refused for now, can be allowed for\s+59:50/);
    expect(draw(<Request item={waiting} at={NOW} />, {}, 'viewer')).not.toContain('Allow once');
  });

  it('says when an answer comes too late', () => {
    expect(draw(<Request item={{ ...waiting, closesAt: at(-1) }} at={NOW} />)).toContain(
      'Too late to allow it',
    );
  });

  it('shows both paths of a script that Hawkeye hesitates about, and no lasting yes', () => {
    const detail = {
      resources: ['/app/build/out'],
      preview: 'Sensitive path named: /bin/sh\nReally deleted:       /app/build/out',
      onceOnly: true,
    };
    const text = draw(<Request item={{ ...waiting, detail }} at={NOW} />);
    for (const part of ['Why Hawkeye hesitates', '/bin/sh', 'Deletes /app/build/out', 'Allow once'])
      expect(text).toContain(part);
    expect(text).not.toContain('Allow for longer');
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
    tool: 'Bash',
    action: 'git push --force',
    decision: 'deny',
    score: 0.9,
    reason: 'Refused until a person allows it.',
    signals: [
      {
        id: 'force_push',
        category: 'destruction',
        score: 0.9,
        title: 'Rewrites the history',
        refs: ['T1485'],
        evidence: 'git push --force',
      },
    ],
    detail: { approval: 'a1b2c3d4' },
    hash: 'f'.repeat(64),
  };

  it('holds the reason, the rule and the proof', () => {
    const text = draw(<Entry entry={entry} />);
    for (const part of [
      'Blocked',
      'Refused until a person allows it.',
      'Destruction: Rewrites the history',
      'T1485',
      'chained hash ffff',
    ])
      expect(text).toContain(part);
  });

  it('leads to the incident, a rule and a stop', () => {
    const text = draw(<Entry entry={entry} />);
    expect(text).toContain('href="/journal?event=12"');
    expect(text).toMatch(/href="\/settings\?part=protection&(amp;)?command=git%20push/);
    expect(text).toContain('Stop this session');
    const viewer = draw(<Entry entry={entry} />, {}, 'viewer');
    expect(viewer).not.toMatch(/Stop this session|Make a rule/);
  });
});

describe('journal', () => {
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
  it('warns when nobody wrote a rule, with what still protects', () => {
    const data: GuardrailsData = {
      guardrails: [
        { id: 'cost', label: 'Cost limit', state: 'off', builtIn: null, yours: 'No limit.' },
      ],
      ownRules: 0,
      sharedRules: 0,
      problem: null,
      untrusted: [],
    };
    expect(draw(<Guardrails data={data} />)).toMatch(
      /Nobody wrote a rule for this project\. .*built-in protections below still work.*Off .*Cost limit/,
    );
    expect(draw(<Guardrails data={{ ...data, ownRules: 1 }} />)).not.toContain('Nobody wrote');
  });
  it('shows an address that was never tried as such', () => {
    const system = {
      alerts: [{ type: 'email', to: 'me@mail.example', events: ['blocked'], tested: null }],
      outbox: { waiting: 0, failing: 0 },
    } as unknown as SystemData;
    const text = draw(<AlertState system={system} onDone={nothing} />);
    expect(text).toMatch(/Send a test.* Never tested .*email, me@mail\.example/);
    expect(text).not.toMatch(/ready/i);
  });
  it('offers to start a local model, without an alarm', () => {
    const found = { available: false, models: [], url: '' };
    expect(draw(<LocalModel provider="ollama" model="m" found={found} />)).toMatch(
      /Not running .*Nothing is less protected.*ollama serve/,
    );
  });
});
