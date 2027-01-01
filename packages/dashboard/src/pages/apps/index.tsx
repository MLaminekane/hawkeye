import { useState } from 'react';
import { api, type AppsData, type AppSummary, type WatchedApp } from '../../api';
import {
  Button,
  ConfirmButton,
  Empty,
  Facts,
  Failure,
  Head,
  Loading,
  Panel,
  Tag,
  Labelled,
  INPUT,
} from '../../components/ui';
import { count, moment } from '../../protection';
import { useLoad, useProtection } from '../../state';
import { PURPOSE } from '../sentinel/words';
import {
  appName,
  appState,
  changeLevel,
  companies,
  notable,
  signatureLine,
  size,
  type App,
} from './words';

export function AppsPage() {
  const { data, error, reload } = useLoad(api.apps, '', false);
  return (
    <>
      <Head title="Applications">
        Agent applications found on this machine: who signed them, what they may do, whom they can
        call, and what changed since the version you accepted.
      </Head>
      {error && <Failure message={error} onRetry={() => void reload()} />}
      <Panel title="On this machine">
        {!data && !error && <Loading lines={5} />}
        {data && !data.supported && (
          <Empty title="Not available on this system">
            The inspection reads macOS applications. Linux and Windows are not covered.
          </Empty>
        )}
        {data?.supported && data.apps.length === 0 && (
          <Empty title="No known agent application">Another application can be read below.</Empty>
        )}
        {data?.supported &&
          data.apps.map((app) => <AppCard key={app.path} app={app} onDone={reload} />)}
        {data?.supported && data.others.length > 0 && (
          <Another paths={data.others} onDone={reload} />
        )}
      </Panel>
      {data?.supported && <Watched data={data} />}
      <p className="max-w-3xl text-xs leading-5 text-hawk-text2">
        Read from the files, without starting anything. A host in the list is written in the
        application: it does not prove that it is called. What a server changes from a distance is
        not seen. A list of the libraries inside (SBOM) and a score of capabilities do not exist
        yet.
      </p>
    </>
  );
}

/** What the monitor read by itself, the applications with something to say first. */
export function Watched({ data: { watched, watching } }: { data: AppsData }) {
  const [all, setAll] = useState(false);
  const { told, quiet } = notable(watched);
  return (
    <Panel title="Read again at each update">
      {told.length === 0 && (
        <Empty title={watched.length > 0 ? 'Nothing to point out' : 'Not read yet'}>
          {watched.length > 0
            ? 'No known company named in the files, and no update that added something hidden.'
            : 'The monitor has to run: Settings, Tools and monitor.'}
        </Empty>
      )}
      <ul>
        {(all ? [...told, ...quiet] : told).map((app) => (
          <WatchedRow key={app.path} app={app} />
        ))}
      </ul>
      <div className="row flex flex-wrap items-center gap-3 px-5 py-3">
        {quiet.length > 0 && (
          <Button onClick={() => setAll(!all)} aria-expanded={all}>
            {all ? 'Show less' : `Show ${count(quiet.length, 'other application')}`}
          </Button>
        )}
        <p className="min-w-0 flex-1 basis-60 text-xs leading-5 text-hawk-text2">{watching}</p>
      </div>
    </Panel>
  );
}

function WatchedRow({ app }: { app: WatchedApp }) {
  const { named, update, problem, unanswered } = app;
  return (
    <li aria-label={`Files of ${app.app}`} className="row space-y-2 px-5 py-3 text-sm">
      <p className="flex flex-wrap items-center gap-2">
        <strong className="font-medium text-hawk-text">{app.app}</strong>
        {update && <Tag tone="warn">Update to look at</Tag>}
        {named.some((n) => n.target) && <Tag tone="warn">Hidden name</Tag>}
        {problem && <Tag tone="neutral">Not read</Tag>}
        <span className="text-hawk-text2">
          {app.version ? `Version ${app.version}, read ${moment(app.read)}` : moment(app.read)}
        </span>
      </p>
      {problem && <p className="break-words text-hawk-text2">{problem}</p>}
      {update && (
        <div className="text-hawk-text">
          <p>
            Added between {update.from} and {update.to}, {moment(update.at)}:
          </p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {update.added.map((text) => (
              <li key={text} className="break-words">
                {text}
              </li>
            ))}
          </ul>
        </div>
      )}
      {named.length > 0 && (
        <ul className="space-y-1">
          {companies(named).map(([first, ...others]) => (
            <li key={`${first!.company} ${first!.purpose}`}>
              <span className="text-hawk-text">
                {first!.company} <span className="text-hawk-text2">{PURPOSE[first!.purpose]}</span>
              </span>
              <span className="block break-all font-mono text-xs text-hawk-text2">
                {[first!, ...others]
                  .map((n) => (n.target ? `${n.host} → ${n.target}` : n.host))
                  .join(', ')}
              </span>
            </li>
          ))}
        </ul>
      )}
      {unanswered > 0 && (
        <p className="text-hawk-text2">
          {count(unanswered, 'name')} got no answer: one of them could hide a company.
        </p>
      )}
    </li>
  );
}

function Another({ paths, onDone }: { paths: string[]; onDone: () => Promise<void> }) {
  const { can, run } = useProtection();
  const [path, setPath] = useState('');
  const [busy, setBusy] = useState(false);
  if (!can('operator')) return null;
  const read = async () => {
    setBusy(true);
    await run(() => api.inspectApp(path));
    await onDone();
    setBusy(false);
    setPath('');
  };
  return (
    <div className="flex flex-wrap items-end gap-3 border-t border-hawk-border-subtle px-5 py-4">
      <div className="min-w-0 flex-1 basis-60">
        <Labelled label="Read another application">
          <select className={INPUT} value={path} onChange={(event) => setPath(event.target.value)}>
            <option value="">Choose one</option>
            {paths.map((item) => (
              <option key={item} value={item}>
                {appName(item)}
              </option>
            ))}
          </select>
        </Labelled>
      </div>
      <Button disabled={busy || path === ''} onClick={() => void read()}>
        {busy ? 'Reading its files' : 'Read it'}
      </Button>
    </div>
  );
}

export function AppCard({ app, onDone }: { app: App; onDone: () => Promise<void> }) {
  const { can, run } = useProtection();
  const [busy, setBusy] = useState(false);
  const { tone, label } = appState(app);
  const { report, reference, lastRead } = app;
  const act = async (action: () => Promise<unknown>) => {
    setBusy(true);
    await run(action);
    await onDone();
    setBusy(false);
  };
  return (
    <article aria-label={appName(app.path)} className="space-y-3 row px-5 py-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold text-hawk-text">{appName(app.path)}</h3>
        <Tag tone={tone}>{label}</Tag>
        <span className="min-w-0 flex-1 basis-48 text-sm text-hawk-text2">
          {report
            ? `Version ${report.version}, read ${moment(report.taken)}`
            : lastRead
              ? `Version ${lastRead.version} was read ${moment(lastRead.taken)}. Read it again to see the details.`
              : ''}
        </span>
        {can('operator') && (
          <Button disabled={busy} onClick={() => void act(() => api.inspectApp(app.path))}>
            {busy ? 'Reading its files' : report ? 'Read again' : 'Read it'}
          </Button>
        )}
      </div>
      {report && (
        <>
          <Changes app={app} />
          <Details report={report} />
          {can('admin') && (app.changes.length > 0 || !reference) && (
            <ConfirmButton
              look="plain"
              disabled={busy}
              question="Compare the next versions with this one?"
              onConfirm={() => void act(() => api.acceptApp(app.path))}
            >
              Accept version {report.version}
            </ConfirmButton>
          )}
        </>
      )}
    </article>
  );
}

function Changes({ app: { changes, reference } }: { app: App }) {
  if (!reference)
    return (
      <p className="text-sm text-hawk-text2">
        No version was accepted yet, so nothing can be compared.
      </p>
    );
  if (changes.length === 0)
    return (
      <p className="text-sm text-hawk-text2">
        Nothing changed since version {reference.version}, accepted {moment(reference.taken)}.
      </p>
    );
  return (
    <div>
      <p className="text-sm text-hawk-text">
        {count(changes.length, 'change')} since version {reference.version}
      </p>
      <ul className="mt-1 space-y-1">
        {changes.slice(0, 50).map(({ level, text }) => (
          <li key={text} className="flex items-start gap-2 text-sm">
            <Tag tone={changeLevel(level).tone}>{changeLevel(level).label}</Tag>
            <span className="min-w-0 break-words text-hawk-text">{text}</span>
          </li>
        ))}
      </ul>
      {changes.length > 50 && (
        <p className="mt-1 text-sm text-hawk-text2">and {changes.length - 50} more</p>
      )}
    </div>
  );
}

function Details({ report }: { report: AppSummary }) {
  const { opaque, wasm } = report;
  return (
    <>
      {opaque.length > 0 && (
        <div className="rounded-lg border border-hawk-red/30 bg-hawk-red/10 px-3 py-2 text-sm text-hawk-text">
          <p>
            <strong className="font-semibold">
              {count(opaque.length, 'module')} cannot be read:
            </strong>{' '}
            encrypted or packed. It does not mean that it is bad. It means that nobody can say what
            it does from its files.
          </p>
          <ul className="mt-1 space-y-0.5 font-mono text-xs">
            {opaque.map((file) => (
              <li key={file.path} className="break-all">
                {file.path}, {size(file.size)}
              </li>
            ))}
          </ul>
        </div>
      )}
      <Facts
        rows={[
          ['Signed by', signatureLine(report.signature)],
          ['May use', report.usages.join(', ') || 'Nothing it has to ask you for'],
          [
            'Can identify you',
            report.identifiers.length > 0
              ? `Reads ${report.identifiers.join(', ')}`
              : 'No known reading of a machine identifier',
          ],
          [
            'Contents',
            `${report.files.toLocaleString()} files, ${count(report.programs, 'program')}, ${count(wasm.length, 'WebAssembly module')}`,
          ],
        ]}
      />
      <More title={`${count(report.hostCount, 'host')} written inside`} items={report.hosts} />
      <More
        title={`${count(report.entitlements.length, 'right')} given by the system`}
        items={report.entitlements}
      />
      <More
        title={count(wasm.length, 'WebAssembly module')}
        items={wasm.map((file) => `${file.path}, ${size(file.size)}`)}
      />
    </>
  );
}

function More({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-hawk-text2 hover:text-hawk-text">{title}</summary>
      <ul className="mt-1 max-h-60 columns-1 gap-6 overflow-auto font-mono text-xs leading-5 text-hawk-text sm:columns-2">
        {items.map((item) => (
          <li key={item} className="break-all">
            {item}
          </li>
        ))}
      </ul>
    </details>
  );
}
