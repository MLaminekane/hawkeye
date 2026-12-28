import { createContext, useContext } from 'react';
import type { OverviewData, Role } from './api';

export interface Protection {
  data: OverviewData | null;
  /** Why the latest refresh failed. `data` then shows the state before it. */
  error: string | null;
  reload: () => Promise<void>;
  days: number;
  setDays: (days: number) => void;
  everyProject: boolean;
  setEveryProject: (every: boolean) => void;
  can: (role: Role) => boolean;
  /** Runs a change, shows its error, then refreshes. */
  run: (action: () => Promise<unknown>) => Promise<void>;
  message: string | null;
  clearMessage: () => void;
}

export const ProtectionContext = createContext<Protection | null>(null);

export function useProtection(): Protection {
  const value = useContext(ProtectionContext);
  if (!value) throw new Error('useProtection needs the layout');
  return value;
}
