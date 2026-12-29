import { describe, expect, it } from 'vitest';
import type { EventData } from '../../api';
import { detailsOf, isLeftOut } from './details';
import { getEventInfo } from './utils';

const event = (type: string, data: object, change: Partial<EventData> = {}): EventData => ({
  id: 'e',
  session_id: 's',
  sequence: 1,
  timestamp: '2026-01-02T10:00:00Z',
  type,
  data: JSON.stringify(data),
  drift_score: null,
  drift_flag: null,
  cost_usd: 0,
  duration_ms: 0,
  ...change,
});
const fact = (made: EventData, name: string) =>
  detailsOf(made)?.facts.find(([label]) => label === name)?.[1];

describe('what a line shows once open', () => {
  it('gives the context and the output of a command, or says that there is none', () => {
    const command = { command: 'pnpm test', args: [], cwd: '/work/shop', exitCode: 0 };
    const silent = event('command', command);
    expect(fact(silent, 'Folder')).toBe('/work/shop');
    expect(fact(silent, 'Took')).toBe('Not measured');
    expect(detailsOf(silent)).toMatchObject({ text: null });
    expect(detailsOf(silent)?.missing).toContain('No output in the recording');
    const spoke = event('command', { ...command, stdout: 'ok' }, { duration_ms: 1500 });
    expect(detailsOf(spoke)).toMatchObject({ text: { body: 'ok' }, missing: null });
    expect(fact(spoke, 'Took')).toBe('1.5 s');
  });

  it('gives the tokens of the model, and says that its text is not recorded', () => {
    const usage = { model: 'm', promptTokens: 900, completionTokens: 100, cacheReadTokens: 800 };
    const answer = event('llm_call', usage, { cost_usd: 0.5 });
    expect(fact(answer, 'Read')).toBe('900 tokens');
    expect(fact(answer, 'From the cache')).toBe('800 tokens');
    expect(fact(answer, 'Written')).toBe('100 tokens');
    expect(detailsOf(answer)?.missing).toContain('not recorded');
    expect(isLeftOut(answer)).toBe(false);
    const old = event('llm_call', { ...usage, leftOut: true, leftOutCost: 77.22 });
    expect(isLeftOut(old)).toBe(true);
    expect(fact(old, 'Left out')).toContain('$77.22');
  });

  it('opens nothing when nothing more was recorded', () => {
    expect(detailsOf(event('decision', { description: 'Session started' }))).toBeNull();
    expect(detailsOf(event('unknown_kind', {}))).toBeNull();
    expect(detailsOf({ ...event('command', {}), data: 'broken' })?.text).toBeNull();
  });

  it('names the tool of the agent, and does not make up a request', () => {
    const tool = { tool: 'mcp__github__create_issue', input: { title: 'x' } };
    expect(getEventInfo('api_call', tool)).toBe('create_issue (github)');
    expect(detailsOf(event('api_call', tool))?.text?.body).toContain('"title": "x"');
    expect(getEventInfo('api_call', { method: 'POST', url: 'https://a.b', statusCode: 200 })).toBe(
      'POST https://a.b, answered 200',
    );
  });
});
