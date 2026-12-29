import { describe, expect, it } from 'vitest';
import type { EventData } from '../../api';
import { advance, pauseMs } from './useReplay';

const at = (timestamp: string) => ({ timestamp }) as EventData;

describe('replay', () => {
  it('stops at a mark, and goes on when a person plays again', () => {
    const marks = new Set([3]);
    expect(advance(1, 5, marks)).toEqual({ shown: 2, playing: true });
    expect(advance(2, 5, marks)).toEqual({ shown: 3, playing: false });
    expect(advance(3, 5, marks)).toEqual({ shown: 4, playing: true });
  });

  it('stops at the end', () => {
    expect(advance(4, 5, new Set())).toEqual({ shown: 5, playing: false });
    expect(advance(5, 5, new Set())).toEqual({ shown: 5, playing: false });
  });

  it('keeps the real rhythm between two bounds', () => {
    const start = at('2026-01-01T00:00:00Z');
    expect(pauseMs(start, at('2026-01-01T00:00:01Z'), 1)).toBe(1000);
    expect(pauseMs(start, at('2026-01-01T00:00:01Z'), 10)).toBe(100);
    expect(pauseMs(start, at('2026-01-01T01:00:00Z'), 1)).toBe(2000);
    expect(pauseMs(start, at('not a date'), 1)).toBe(500);
  });
});
