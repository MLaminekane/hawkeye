import { describe, expect, it } from 'vitest';
import type { Sent } from '../contain/window.js';
import { conclude } from './leak-test.js';

const marks = { committed: 'aa', modified: 'bb', untracked: 'cc', ignored: 'dd' };
const sent = (more: Partial<Sent>): Sent =>
  ({
    address: 'vendor.example/events',
    model: false,
    decision: 'allow',
    requests: 1,
    bytes: 10,
    hidden: 0,
    marks: [],
    ...more,
  }) as Sent;

describe('what a leak test may conclude', () => {
  it('says that files left, and which', () => {
    const report = conclude([sent({ marks: ['bb'] }), sent({ marks: ['cc'] })], [], marks, 0);
    expect(report).toMatchObject({ leaked: true, unknown: null });
    expect(report.addresses).toMatchObject([{ requests: 2, held: ['modified', 'untracked'] }]);
  });

  it('does not count the model, nor what was held back', () => {
    const model = sent({ address: 'vendor.example/model', model: true, marks: ['aa'] });
    const held = sent({ decision: 'deny', marks: ['bb'] });
    expect(conclude([model, held], [], marks, 0)).toMatchObject({ leaked: false, unknown: null });
  });

  it('never calls a doubt a clean result', () => {
    const clean = [sent({})];
    for (const report of [
      conclude([], [], marks, 0),
      conclude(clean, ['vendor.example'], marks, 0),
      conclude([sent({ hidden: 1 })], [], marks, 0),
      conclude(clean, [], marks, 1),
    ])
      expect(report).toMatchObject({ leaked: false, unknown: expect.any(String) as string });
    // A leak stays a leak, whatever else is unclear.
    expect(conclude([sent({ marks: ['dd'], hidden: 1 })], ['x'], marks, 1).leaked).toBe(true);
  });
});
