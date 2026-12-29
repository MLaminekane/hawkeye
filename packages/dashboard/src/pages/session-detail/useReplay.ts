import { useCallback, useEffect, useState } from 'react';
import type { EventData } from '../../api';

/** The real pause between two actions, kept short enough to watch. */
export function pauseMs(from: EventData, to: EventData, speed: number): number {
  const gap = new Date(to.timestamp).getTime() - new Date(from.timestamp).getTime();
  return Number.isFinite(gap) ? Math.min(Math.max(gap / speed, 100), 2000) : 500;
}

/** What playing does next: show one more action, and stop there at a mark or at the end. */
export function advance(shown: number, total: number, marks: ReadonlySet<number>) {
  const next = Math.min(shown + 1, total);
  return { shown: next, playing: next < total && !marks.has(next) };
}

export interface Replay {
  open: boolean;
  /** How many actions are on the screen. The last of them is the current one. */
  shown: number;
  playing: boolean;
  speed: number;
  marks: ReadonlySet<number>;
  toggle: () => void;
  seek: (shown: number) => void;
  play: () => void;
  setSpeed: (speed: number) => void;
  mark: () => void;
}

export function useReplay(events: EventData[]): Replay {
  const total = events.length;
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState(1);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [marks, setMarks] = useState<ReadonlySet<number>>(new Set());

  const seek = useCallback(
    (to: number) => {
      setPlaying(false);
      setShown(Math.min(Math.max(to, 1), total));
    },
    [total],
  );
  const play = useCallback(() => {
    if (!playing && shown >= total) setShown(1);
    setPlaying(!playing);
  }, [playing, shown, total]);
  const mark = useCallback(() => {
    setMarks((before) => {
      const after = new Set(before);
      if (!after.delete(shown)) after.add(shown);
      return after;
    });
  }, [shown]);
  const toggle = useCallback(() => {
    setOpen((was) => !was);
    setPlaying(false);
    setShown(1);
  }, []);

  useEffect(() => {
    if (!open || !playing || shown >= total) return;
    const timer = setTimeout(
      () => {
        const next = advance(shown, total, marks);
        setShown(next.shown);
        setPlaying(next.playing);
      },
      pauseMs(events[shown - 1], events[shown], speed),
    );
    return () => clearTimeout(timer);
  }, [open, playing, shown, total, speed, marks, events]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      const at = e.target instanceof HTMLElement ? e.target : null;
      // A field keeps its keys, and Space on a button presses that button.
      if (at?.closest('input, textarea, select')) return;
      if (e.key === ' ' && at?.closest('button, a, summary')) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const act = {
        ArrowRight: () => seek(shown + 1),
        ArrowLeft: () => seek(shown - 1),
        ' ': play,
        b: mark,
        B: mark,
      }[e.key];
      if (!act) return;
      e.preventDefault();
      act();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, shown, seek, play, mark]);

  return { open, shown, playing, speed, marks, toggle, seek, play, setSpeed, mark };
}
