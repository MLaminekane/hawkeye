import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { api, ApiError, hawkeyeWs, type HomeData, type Role } from '../api';
import { LEVELS, moment } from '../protection';
import { ProtectionContext, useProtection } from '../state';
import { FreezeButton, HoldBar } from './Freeze';
import { Icon, type IconName } from './icons';
import { Code, Failure, Folder, Loading, Tag } from './ui';

interface Page {
  to: string;
  label: string;
  icon: IconName;
}

/** First what decides, then what checks, then what only looks back. */
const MENU: { title: string; pages: Page[] }[] = [
  {
    title: 'Control',
    pages: [
      { to: '/', label: 'Home', icon: 'home' },
      { to: '/approvals', label: 'Approvals', icon: 'approvals' },
      { to: '/activity', label: 'Activity', icon: 'activity' },
      { to: '/agents', label: 'Agents', icon: 'agents' },
      { to: '/policy', label: 'Policy', icon: 'policy' },
      { to: '/journal', label: 'Journal', icon: 'journal' },
    ],
  },
  {
    title: 'Checks',
    pages: [
      { to: '/apps', label: 'Applications', icon: 'apps' },
      { to: '/sentinel', label: 'This machine', icon: 'machine' },
      { to: '/packages', label: 'Packages', icon: 'packages' },
      { to: '/intrusion', label: 'Intrusion tests', icon: 'intrusion' },
    ],
  },
  {
    title: 'Analysis',
    pages: [
      { to: '/sessions', label: 'Sessions', icon: 'sessions' },
      { to: '/compare', label: 'Compare', icon: 'compare' },
    ],
  },
  {
    title: 'Setup',
    pages: [
      { to: '/projects', label: 'Projects', icon: 'projects' },
      { to: '/settings', label: 'Settings', icon: 'settings' },
    ],
  },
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
      className="rounded-full p-1.5 text-hawk-text2 transition hover:bg-hawk-surface3/60 hover:text-hawk-text"
    >
      <Icon name={light ? 'moon' : 'sun'} className="h-[1.125rem] w-[1.125rem]" />
    </button>
  );
}

function SignIn({ expired }: { expired: boolean }) {
  return (
    <main className="mx-auto max-w-lg px-6 py-24">
      <img src="/favicon.svg" alt="" className="mb-6 h-14 w-14" />
      <h1 className="text-3xl font-bold tracking-tight text-hawk-text">
        {expired ? 'This link was already used or is too old' : 'Sign in'}
      </h1>
      <p className="mt-3 text-sm leading-6 text-hawk-text2">
        Somebody already signed in? They make a link in Settings, People. Otherwise make one in a
        terminal of this machine. It works once, within 10 minutes.
      </p>
      <p className="mt-4">
        <Code>{`hawkeye access link --url ${window.location.origin}`}</Code>
      </p>
      <p className="mt-4 text-sm leading-6 text-hawk-text2">
        Whoever makes the link chooses what you may do: read, answer, or change the settings.
      </p>
    </main>
  );
}

function Waiting() {
  const { home } = useProtection();
  const waiting = home?.approvals.length ?? 0;
  if (waiting === 0) return null;
  return (
    <span
      aria-label={`${waiting} waiting for a decision`}
      className="min-w-5 rounded-full bg-hawk-accent px-1.5 text-center text-xs font-semibold leading-5 tabular-nums text-white"
    >
      {waiting}
    </span>
  );
}

function PageLink({ page: { to, label, icon }, onClick }: { page: Page; onClick?: () => void }) {
  return (
    <NavLink
      to={to}
      end={to === '/'}
      onClick={onClick}
      className={({ isActive }) =>
        `flex items-center gap-2.5 rounded-[10px] px-2.5 py-1.5 text-sm transition-colors ${
          isActive
            ? 'bg-hawk-surface3/70 font-medium text-hawk-text'
            : 'text-hawk-text hover:bg-hawk-surface3/40'
        }`
      }
    >
      {({ isActive }) => (
        <>
          <Icon
            name={icon}
            className={`h-[1.125rem] w-[1.125rem] ${isActive ? 'text-hawk-orange' : 'text-hawk-text2'}`}
          />
          <span className="flex-1">{label}</span>
          {to === '/approvals' && <Waiting />}
        </>
      )}
    </NavLink>
  );
}

const Menu = ({ onClick }: { onClick?: () => void }) => (
  <div className="space-y-5">
    {MENU.map(({ title, pages }) => (
      <div key={title}>
        <p className="px-2.5 pb-1 text-xs font-semibold text-hawk-text3">{title}</p>
        {pages.map((page) => (
          <PageLink key={page.to} page={page} onClick={onClick} />
        ))}
      </div>
    ))}
  </div>
);

/** On a phone: what is needed in a hurry under the thumb, and the rest one touch away. */
function Tabs() {
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  const { me } = useProtection();
  const first = MENU[0]!.pages.slice(0, 4);
  const inMore = !first.some(({ to }) => to === pathname);
  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false);
    addEventListener('keydown', close);
    return () => removeEventListener('keydown', close);
  }, [open]);
  const tab = (active: boolean) =>
    `relative flex flex-1 flex-col items-center gap-0.5 rounded-xl py-1.5 text-[0.6875rem] font-medium ${active ? 'text-hawk-orange' : 'text-hawk-text2'}`;
  return (
    <nav aria-label="Main" className="lg:hidden">
      {open && (
        <div className="fixed inset-0 z-40 bg-black/40" onClick={() => setOpen(false)}>
          <div
            id="more-pages"
            className="card absolute inset-x-3 bottom-24 max-h-[70vh] overflow-y-auto p-3"
            onClick={(event) => event.stopPropagation()}
          >
            <Menu onClick={() => setOpen(false)} />
            <div className="mt-4 flex items-center justify-between border-t border-hawk-border-subtle px-2.5 pt-3 text-sm text-hawk-text2">
              {me.name}, {me.role}
              <ThemeButton />
            </div>
          </div>
        </div>
      )}
      <div className="bar fixed inset-x-0 bottom-0 z-50 flex border-t border-hawk-border-subtle px-2 pb-[max(0.375rem,env(safe-area-inset-bottom))] pt-1">
        {first.map(({ to, label, icon }) => (
          <NavLink
            key={to}
            to={to}
            end={to === '/'}
            onClick={() => setOpen(false)}
            className={({ isActive }) => tab(isActive && !open)}
          >
            <Icon name={icon} className="h-6 w-6" />
            {label}
            {to === '/approvals' && (
              <span className="absolute left-1/2 top-0 ml-1.5">
                <Waiting />
              </span>
            )}
          </NavLink>
        ))}
        <button
          type="button"
          aria-expanded={open}
          aria-controls="more-pages"
          onClick={() => setOpen(!open)}
          className={tab(open || inMore)}
        >
          <Icon name="more" className="h-6 w-6" />
          More
        </button>
      </div>
    </nav>
  );
}

function Shell() {
  const { home, error, readAt, reload, me, message, clearMessage } = useProtection();
  const level = home && LEVELS[home.state.level];
  const { pathname } = useLocation();
  return (
    <div className="min-h-screen lg:grid lg:grid-cols-[15.5rem_minmax(0,1fr)]">
      <a
        href="#content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-50 focus:rounded-full focus:bg-hawk-surface focus:px-4 focus:py-2 focus:text-hawk-text"
      >
        Skip the menu
      </a>
      <nav
        aria-label="Main"
        className="bar sticky top-0 hidden h-screen flex-col gap-6 overflow-y-auto border-r border-hawk-border-subtle px-3 py-5 lg:flex"
      >
        <div className="flex items-center justify-between gap-2 pl-2.5">
          <Link to="/" className="flex items-center gap-2.5 text-[0.9375rem] font-semibold">
            <img src="/favicon.svg" alt="" className="h-7 w-7" />
            Hawkeye
          </Link>
          <ThemeButton />
        </div>
        {home && (
          <Link
            to="/projects"
            className="block rounded-[10px] bg-hawk-text/5 px-2.5 py-1.5 text-sm font-medium text-hawk-text hover:bg-hawk-text/10"
          >
            <span className="block text-xs font-normal text-hawk-text2">Project</span>
            {home.machineOnly ? 'This Mac' : <Folder path={home.project} />}
          </Link>
        )}
        <Menu />
        <div className="mt-auto space-y-4 px-2.5">
          {/* The home page says it in full, just beside. */}
          {level && pathname !== '/' && (
            <div className="space-y-3">
              <Link to="/" className="block">
                <Tag tone={level.tone}>{level.label}</Tag>
              </Link>
              <FreezeButton />
            </div>
          )}
          <p className="flex items-center gap-2.5 text-[0.8125rem] text-hawk-text">
            <span
              aria-hidden="true"
              className="grid h-8 w-8 place-items-center rounded-full bg-hawk-surface3 text-sm font-semibold uppercase"
            >
              {me.name.slice(0, 1)}
            </span>
            <span>
              {me.name}
              <span className="sr-only">, </span>
              <span className="block text-xs capitalize text-hawk-text2">{me.role}</span>
            </span>
          </p>
        </div>
      </nav>
      <div className="min-w-0">
        <UpdatedBar />
        <HoldBar />
        <main
          id="content"
          className="mx-auto max-w-5xl space-y-8 px-4 pb-28 pt-8 sm:px-8 lg:pb-16 lg:pt-10"
        >
          {error && home && readAt && (
            <Failure
              message={`${error} This page shows ${moment(new Date(readAt).toISOString())}.`}
              onRetry={() => void reload()}
            />
          )}
          {message && (
            // The click can be far down the page.
            <div className="sticky top-3 z-40">
              <Failure message={message} label="Close" onRetry={clearMessage} />
            </div>
          )}
          <Outlet />
        </main>
      </div>
      <Tabs />
    </div>
  );
}

/** The page and its server are still the old ones: they work together until the person restarts. */
export function UpdatedBar() {
  const { home } = useProtection();
  if (!home?.updated) return null;
  return (
    <p role="status" className="bg-hawk-text/5 px-4 py-2.5 text-sm text-hawk-text sm:px-8">
      Hawkeye was updated. To use the new version, stop <Code>hawkeye serve</Code> and start it
      again, or quit the application and open it.
    </p>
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

  // For who looks at another tab. The Mac application reads the number for its icon.
  const waiting = home?.approvals.length ?? 0;
  useEffect(() => {
    document.title = waiting > 0 ? `(${waiting}) Hawkeye` : 'Hawkeye';
  }, [waiting]);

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
