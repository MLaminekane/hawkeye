import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { api, ApiError, hawkeyeWs, type HomeData, type Role } from '../api';
import { LEVELS, moment } from '../protection';
import { ProtectionContext, useProtection } from '../state';
import { FreezeButton, HoldBar } from './Freeze';
import { Code, Failure, Loading, Tag } from './ui';

/** First what decides, then what checks, then what only looks back. */
const MENU = [
  {
    title: 'Control',
    pages: [
      { to: '/', label: 'Home' },
      { to: '/approvals', label: 'Approvals' },
      { to: '/activity', label: 'Activity' },
      { to: '/agents', label: 'Agents' },
      { to: '/policy', label: 'Policy' },
      { to: '/journal', label: 'Journal' },
    ],
  },
  {
    title: 'Checks',
    pages: [
      { to: '/apps', label: 'Applications' },
      { to: '/sentinel', label: 'This machine' },
      { to: '/intrusion', label: 'Intrusion tests' },
    ],
  },
  {
    title: 'Analysis',
    pages: [
      { to: '/sessions', label: 'Sessions' },
      { to: '/compare', label: 'Compare' },
    ],
  },
  { title: 'Setup', pages: [{ to: '/settings', label: 'Settings' }] },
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
      className="rounded-lg px-2 py-1.5 text-hawk-text2 hover:bg-hawk-surface2 hover:text-hawk-text focus-visible:outline-2 focus-visible:outline-hawk-orange"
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

function Menu() {
  const { home } = useProtection();
  const waiting = home?.approvals.length ?? 0;
  return (
    <div className="scrollbar-hide flex gap-1 overflow-x-auto lg:block lg:space-y-5 lg:overflow-visible">
      {MENU.map(({ title, pages }) => (
        <div key={title} className="contents lg:block">
          <p className="hidden px-3 pb-1 text-xs font-medium text-hawk-text3 lg:block">{title}</p>
          {pages.map(({ to, label }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              className={({ isActive }) =>
                `flex items-center justify-between gap-2 whitespace-nowrap rounded-lg px-3 py-1.5 text-sm focus-visible:outline-2 focus-visible:outline-hawk-orange ${
                  isActive
                    ? 'bg-hawk-surface3 font-medium text-hawk-text'
                    : 'text-hawk-text2 hover:bg-hawk-surface2 hover:text-hawk-text'
                }`
              }
            >
              {label}
              {to === '/approvals' && waiting > 0 && (
                <span
                  aria-label={`${waiting} waiting for a decision`}
                  className="rounded-full bg-hawk-orange px-1.5 text-xs font-semibold tabular-nums text-hawk-bg"
                >
                  {waiting}
                </span>
              )}
            </NavLink>
          ))}
        </div>
      ))}
    </div>
  );
}

function Shell() {
  const { home, error, readAt, reload, me, message, clearMessage } = useProtection();
  const level = home && LEVELS[home.state.level];
  const { pathname } = useLocation();
  return (
    <div className="min-h-screen lg:grid lg:grid-cols-[14rem_minmax(0,1fr)]">
      <a
        href="#content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-50 focus:rounded-lg focus:bg-hawk-surface focus:px-3 focus:py-2 focus:text-hawk-text"
      >
        Skip the menu
      </a>
      <nav
        aria-label="Main"
        className="sticky top-0 z-40 border-b border-hawk-border-subtle bg-hawk-surface px-3 py-2 lg:flex lg:h-screen lg:flex-col lg:gap-5 lg:overflow-y-auto lg:border-b-0 lg:border-r lg:py-4"
      >
        <div className="flex items-center justify-between gap-2 pb-2 lg:px-1 lg:pb-0">
          <Link to="/" className="flex items-center gap-2 font-semibold text-hawk-text">
            <img src="/favicon.svg" alt="" className="h-6 w-6" />
            Hawkeye
          </Link>
          <span className="flex items-center gap-2">
            <span className="lg:hidden">{level && <Tag tone={level.tone}>{level.label}</Tag>}</span>
            <ThemeButton />
          </span>
        </div>
        {/* The home page says it in full, just beside. */}
        {level && pathname !== '/' && (
          <Link to="/" className="hidden px-3 lg:block">
            <Tag tone={level.tone}>{level.label}</Tag>
          </Link>
        )}
        <Menu />
        <div className="hidden space-y-3 lg:mt-auto lg:block">
          {pathname !== '/' && <FreezeButton />}
          <p className="px-1 text-xs text-hawk-text3">
            {me.name}, {me.role}
          </p>
        </div>
      </nav>
      <div className="min-w-0">
        <HoldBar />
        <main id="content" className="mx-auto max-w-6xl space-y-4 px-4 py-5 sm:px-6">
          {error && home && readAt && (
            <Failure
              message={`${error} This page shows ${moment(new Date(readAt).toISOString())}.`}
              onRetry={() => void reload()}
            />
          )}
          {message && <Failure message={message} label="Close" onRetry={clearMessage} />}
          <Outlet />
        </main>
      </div>
    </div>
  );
}

const RANK: Role[] = ['viewer', 'operator', 'admin'];

export function Layout() {
  const [me, setMe] = useState<{ name: string; role: Role } | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'signed-out' | 'offline'>('loading');
  const [home, setHome] = useState<HomeData | null>(null);
  const [readAt, setReadAt] = useState<number | null>(null);
  const [turn, setTurn] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const { search } = useLocation();
  const latest = useRef(0);

  const signIn = useCallback(async () => {
    setState('loading');
    try {
      setMe(await api.me());
      setState('ready');
    } catch (cause) {
      setState(cause instanceof ApiError && cause.status === 401 ? 'signed-out' : 'offline');
    }
  }, []);
  useEffect(() => void signIn(), [signIn]);

  const reload = useCallback(async () => {
    const mine = ++latest.current;
    setTurn((n) => n + 1);
    try {
      const next = await api.home();
      // A slow answer must not replace a newer one.
      if (mine !== latest.current) return;
      setHome(next);
      setReadAt(Date.now());
      setError(null);
    } catch (cause) {
      if (mine !== latest.current) return;
      if (cause instanceof ApiError && cause.status === 401) setState('signed-out');
      else
        setError(
          cause instanceof ApiError
            ? cause.message
            : 'Hawkeye does not answer. Is `hawkeye serve` still running?',
        );
    }
  }, []);

  useEffect(() => {
    if (state !== 'ready') return;
    void reload();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = hawkeyeWs.subscribe((m) => {
      timer ??= setTimeout(
        () => {
          timer = null;
          void reload();
        },
        m.type === 'guard' ? 300 : 3000,
      );
    });
    const regular = setInterval(() => void reload(), 30_000);
    return () => {
      unsubscribe();
      clearInterval(regular);
      if (timer) clearTimeout(timer);
    };
  }, [state, reload]);

  const value = useMemo(
    () => ({
      home,
      error,
      readAt,
      turn,
      reload,
      me: me ?? { name: '', role: 'viewer' as const },
      message,
      clearMessage: () => setMessage(null),
      can: (needed: Role) => me !== null && RANK.indexOf(me.role) >= RANK.indexOf(needed),
      run: async (action: () => Promise<unknown>) => {
        setMessage(null);
        let worked = true;
        try {
          await action();
        } catch (cause) {
          worked = false;
          setMessage(cause instanceof Error ? cause.message : String(cause));
        }
        await reload();
        return worked;
      },
    }),
    [home, error, readAt, turn, reload, message, me],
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
