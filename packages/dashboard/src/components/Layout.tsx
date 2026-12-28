import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { api, ApiError, hawkeyeWs, type OverviewData, type Role } from '../api';
import { ProtectionContext, useProtection } from '../state';
import { Button, Code, ConfirmButton, Failure, Loading } from './ui';

const PAGES = [
  { to: '/', label: 'Security' },
  { to: '/log', label: 'Log' },
  { to: '/sessions', label: 'Sessions' },
  { to: '/compare', label: 'Compare' },
  { to: '/settings', label: 'Settings' },
];

function ThemeButton() {
  const [light, setLight] = useState(() => document.documentElement.classList.contains('light'));
  const toggle = () => {
    const next = light ? 'dark' : 'light';
    document.documentElement.classList.remove('dark', 'light');
    document.documentElement.classList.add(next);
    localStorage.setItem('hawkeye-theme', next);
    setLight(!light);
  };
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={light ? 'Use the dark theme' : 'Use the light theme'}
      className="rounded-lg px-2 py-1.5 text-hawk-text2 hover:bg-hawk-surface2 hover:text-hawk-text"
    >
      {light ? '☾' : '☀'}
    </button>
  );
}

function SignIn({ expired }: { expired: boolean }) {
  return (
    <main className="mx-auto max-w-lg px-6 py-24">
      <h1 className="text-xl font-semibold text-hawk-text">
        {expired ? 'This link was already used or is too old' : 'Sign in'}
      </h1>
      <p className="mt-3 text-sm leading-6 text-hawk-text2">
        In a terminal of this machine, create a link and open it here. It works once, within 10
        minutes.
      </p>
      <p className="mt-4">
        <Code>{`hawkeye access link --url ${window.location.origin}`}</Code>
      </p>
      <p className="mt-4 text-sm leading-6 text-hawk-text2">
        Someone else runs Hawkeye? Ask them for a link. They choose what you may do with{' '}
        <Code>--role viewer</Code>, <Code>operator</Code> or <Code>admin</Code>.
      </p>
    </main>
  );
}

/** Seen on every page, because it changes the meaning of everything else. */
function StopBar() {
  const { data, can, run } = useProtection();
  const everything = data?.stops.find((s) => s.target === '*');
  if (!everything)
    return data?.frozen ? <FreezeBar by={data.frozen.by} reason={data.frozen.reason} /> : null;
  return (
    <div role="alert" className="border-b border-hawk-red/40 bg-hawk-red/15">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-sm text-hawk-text sm:px-6">
        <span>
          <strong>Every agent is stopped</strong> by {everything.by}: {everything.reason}
        </span>
        {can('operator') && (
          <Button onClick={() => void run(() => api.resume('*'))}>Let them continue</Button>
        )}
      </div>
    </div>
  );
}

function FreezeBar({ by, reason }: { by: string; reason: string }) {
  const { can, run } = useProtection();
  return (
    <div role="alert" className="border-b border-hawk-amber/40 bg-hawk-amber/15">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-sm text-hawk-text sm:px-6">
        <span>
          <strong>Every change is frozen</strong> by {by}: {reason}. Agents can still read.
        </span>
        {can('operator') && (
          <Button onClick={() => void run(() => api.unfreeze())}>Allow changes again</Button>
        )}
      </div>
    </div>
  );
}

function Shell() {
  const { data, can, run, message, clearMessage } = useProtection();
  const waiting = data?.approvals.length ?? 0;
  const stopped = data?.stops.some((s) => s.target === '*') ?? false;
  return (
    <div className="min-h-screen">
      <nav
        aria-label="Main"
        className="sticky top-0 z-40 border-b border-hawk-border-subtle bg-hawk-surface"
      >
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2 sm:px-6">
          <Link to="/" className="flex items-center gap-2 font-semibold text-hawk-text">
            <img src="/favicon.svg" alt="" className="h-6 w-6" />
            Hawkeye
          </Link>
          <div className="scrollbar-hide order-last flex w-full gap-1 overflow-x-auto sm:order-none sm:w-auto sm:flex-1">
            {PAGES.map(({ to, label }) => (
              <NavLink
                key={to}
                to={to}
                end={to === '/'}
                className={({ isActive }) =>
                  `flex items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-sm ${
                    isActive
                      ? 'bg-hawk-surface3 font-medium text-hawk-text'
                      : 'text-hawk-text2 hover:text-hawk-text'
                  }`
                }
              >
                {label}
                {to === '/' && waiting > 0 && (
                  <span
                    aria-label={`${waiting} waiting for a decision`}
                    className="rounded-full bg-hawk-amber px-1.5 text-xs font-semibold text-hawk-bg"
                  >
                    {waiting}
                  </span>
                )}
              </NavLink>
            ))}
          </div>
          <div className="ml-auto flex items-center gap-2">
            <ThemeButton />
            {can('operator') && !stopped && !data?.frozen && (
              <ConfirmButton
                question="Refuse every change?"
                onConfirm={() => void run(() => api.freeze())}
              >
                Freeze changes
              </ConfirmButton>
            )}
            {can('operator') && !stopped && (
              <ConfirmButton
                question="Refuse every action?"
                onConfirm={() => void run(() => api.stop('*'))}
              >
                Stop everything
              </ConfirmButton>
            )}
          </div>
        </div>
      </nav>
      <StopBar />
      <main className="mx-auto max-w-6xl space-y-4 px-4 py-5 sm:px-6">
        {message && <Failure message={message} onRetry={clearMessage} />}
        <Outlet />
      </main>
    </div>
  );
}

const RANK: Role[] = ['viewer', 'operator', 'admin'];

export function Layout() {
  const [role, setRole] = useState<Role | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'signed-out' | 'offline'>('loading');
  const [data, setData] = useState<OverviewData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [days, setDays] = useState(1);
  const [everyProject, setEveryProject] = useState(false);
  const { search } = useLocation();
  const latest = useRef(0);

  const signIn = useCallback(async () => {
    setState('loading');
    try {
      setRole((await api.me()).role);
      setState('ready');
    } catch (cause) {
      setState(cause instanceof ApiError && cause.status === 401 ? 'signed-out' : 'offline');
    }
  }, []);
  useEffect(() => void signIn(), [signIn]);

  const reload = useCallback(async () => {
    const turn = ++latest.current;
    try {
      const next = await api.overview(days, everyProject ? 'all' : undefined);
      // A slow answer must not replace a newer one.
      if (turn !== latest.current) return;
      setData(next);
      setError(null);
    } catch (cause) {
      if (turn !== latest.current) return;
      if (cause instanceof ApiError && cause.status === 401) setState('signed-out');
      else
        setError(
          cause instanceof ApiError
            ? cause.message
            : 'Hawkeye does not answer. Is `hawkeye serve` still running?',
        );
    }
  }, [days, everyProject]);

  useEffect(() => {
    if (state !== 'ready') return;
    void reload();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const soon = (delay: number) => {
      timer ??= setTimeout(() => {
        timer = null;
        void reload();
      }, delay);
    };
    const unsubscribe = hawkeyeWs.subscribe((m) => soon(m.type === 'guard' ? 300 : 3000));
    const regular = setInterval(() => void reload(), 30_000);
    return () => {
      unsubscribe();
      clearInterval(regular);
      if (timer) clearTimeout(timer);
    };
  }, [state, reload]);

  const value = useMemo(
    () => ({
      data,
      error,
      reload,
      days,
      setDays,
      everyProject,
      setEveryProject,
      message,
      clearMessage: () => setMessage(null),
      can: (needed: Role) => role !== null && RANK.indexOf(role) >= RANK.indexOf(needed),
      run: async (action: () => Promise<unknown>) => {
        setMessage(null);
        try {
          await action();
        } catch (cause) {
          setMessage(cause instanceof Error ? cause.message : String(cause));
        }
        await reload();
      },
    }),
    [data, error, reload, days, everyProject, message, role],
  );

  if (state === 'loading') return <Loading />;
  if (state === 'signed-out') return <SignIn expired={search.includes('link=expired')} />;
  if (state === 'offline')
    return (
      <main className="mx-auto max-w-lg px-6 py-24">
        <Failure
          message="Hawkeye does not answer. Start it with: hawkeye serve"
          onRetry={() => void signIn()}
        />
      </main>
    );
  return (
    <ProtectionContext.Provider value={value}>
      <Shell />
    </ProtectionContext.Provider>
  );
}
