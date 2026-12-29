import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { HomeData, Role } from './api';

export interface Protection {
  home: HomeData | null;
  /** Why the latest refresh failed. `home` then shows the state before it. */
  error: string | null;
  /** When `home` was read. */
  readAt: number | null;
  /** Grows each time something happened: pages read their own data again. */
  turn: number;
  reload: () => Promise<void>;
  me: { name: string; role: Role };
  can: (role: Role) => boolean;
  /** Runs a change, shows its error, then refreshes. Tells if it worked. */
  run: (action: () => Promise<unknown>) => Promise<boolean>;
  message: string | null;
  clearMessage: () => void;
}

export const ProtectionContext = createContext<Protection | null>(null);

export function useProtection(): Protection {
  const value = useContext(ProtectionContext);
  if (!value) throw new Error('useProtection needs the layout');
  return value;
}

export interface Loaded<T> {
  data: T | null;
  error: string | null;
  /** An answer arrived, also when the answer is that there is nothing. */
  loaded: boolean;
  reload: () => Promise<void>;
}

/**
 * Data of one page. Read again when `key` changes, and, when `live`, each time something happens.
 * The old data stays on the screen meanwhile.
 */
export function useLoad<T>(read: () => Promise<T>, key = '', live = true): Loaded<T> {
  const { turn } = useProtection();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const latest = useRef(0);
  const reader = useRef(read);
  reader.current = read;
  const reload = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const next = await reader.current();
      // A slow answer must not replace a newer one.
      if (mine !== latest.current) return;
      setData(next);
      setLoaded(true);
      setError(null);
    } catch (cause) {
      if (mine === latest.current) setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, []);
  const moment = live ? turn : 0;
  useEffect(() => void reload(), [reload, key, moment]);
  return { data, error, loaded, reload };
}
