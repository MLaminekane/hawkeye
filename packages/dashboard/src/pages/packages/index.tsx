import { useState } from 'react';
import {
  Button,
  Empty,
  Facts,
  Failure,
  Folder,
  Head,
  INPUT,
  Labelled,
  Loading,
  Panel,
  Tag,
} from '../../components/ui';
import { manage, type PackageScan } from '../../manage';
import { count, moment } from '../../protection';
import { useLoad, useProtection } from '../../state';

export function PackagesPage() {
  const { can, run } = useProtection();
  const { data, error, reload } = useLoad(manage.packages, '', false);
  const [scan, setScan] = useState<PackageScan | null>(null);
  const [busy, setBusy] = useState(false);
  const look = async () => {
    setBusy(true);
    await run(async () => setScan(await manage.scanPackages()));
    setBusy(false);
  };
  return (
    <>
      <Head title="Packages">
        Compares the packages of this project with a list of versions known to be bad. What an agent
        installs is compared with the same list before it runs.
      </Head>
      {error && <Failure message={error} onRetry={() => void reload()} />}
      <Panel
        title="In this project"
        aside={
          can('operator') && (
            <Button look="primary" disabled={busy} onClick={() => void look()}>
              {busy ? 'Reading' : scan ? 'Look again' : 'Look now'}
            </Button>
          )
        }
      >
        {scan ? (
          <Found scan={scan} />
        ) : (
          <Empty title="Not looked at yet">It reads the files, and installs nothing.</Empty>
        )}
      </Panel>
      <Panel title="The list">
        {!data && !error && <Loading />}
        {data && (
          <div className="space-y-4 px-5 py-4">
            <Facts
              rows={[
                [
                  'It knows',
                  `${count(data.list.totalPackages, 'package')}, ${count(data.list.totalVersions, 'version')}`,
                ],
                ['Changed', data.list.lastUpdated],
                ['Comes from', data.feed ?? 'This version of Hawkeye, and what you added'],
              ]}
            />
            <p className="text-sm text-hawk-text2">
              A short list: a package that is not in it can still be bad.
            </p>
            {data.oldHook && can('admin') && (
              <div className="flex flex-wrap items-center gap-3 text-sm text-hawk-text">
                <span className="min-w-0 flex-1 basis-60">
                  An older version left a hook in ~/.npmrc. npm ignores it.
                </span>
                <Button onClick={() => void run(manage.removeOldHook).then(() => reload())}>
                  Remove it
                </Button>
              </div>
            )}
            {can('admin') && <Change feed={data.feed} onDone={reload} />}
          </div>
        )}
      </Panel>
    </>
  );
}

export function Found({ scan }: { scan: PackageScan }) {
  return (
    <div className="text-sm">
      <p role="status" className="flex flex-wrap items-center gap-2 px-5 py-3 text-hawk-text">
        <Tag tone={scan.threats.length > 0 ? 'bad' : scan.scanned > 0 ? 'good' : 'neutral'}>
          {scan.threats.length > 0
            ? `${scan.threats.length} bad`
            : scan.scanned > 0
              ? 'None known as bad'
              : 'Nothing to read'}
        </Tag>
        <span>
          {count(scan.scanned, 'package')} of <Folder path={scan.project} />, {moment(scan.time)}
        </span>
      </p>
      <ul>
        {scan.threats.map((threat) => (
          <li key={threat.indicator} className="row space-y-0.5 px-5 py-2.5">
            <Tag tone="bad">{threat.indicator}</Tag>
            <p className="break-words text-hawk-text2">
              {threat.description} {threat.reference}
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Change({ feed, onDone }: { feed: string | null; onDone: () => Promise<void> }) {
  const { run } = useProtection();
  const [url, setUrl] = useState(feed ?? '');
  const [value, setValue] = useState('');
  const [description, setDescription] = useState('');
  const [said, setSaid] = useState<string | null>(null);
  const act = async (action: () => Promise<string>) => {
    setSaid(null);
    await run(async () => setSaid(await action()));
    await onDone();
  };
  return (
    <div className="space-y-5 border-t border-hawk-border-subtle pt-4">
      <form
        aria-label="Add a bad package"
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          void act(async () => {
            await manage.addPackage(value, description);
            setValue('');
            setDescription('');
            return 'Added. An agent that installs it is stopped.';
          });
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Labelled label="Package and version">
            <input
              className={`${INPUT} font-mono`}
              placeholder="axios@1.14.1"
              value={value}
              onChange={(event) => setValue(event.target.value)}
            />
          </Labelled>
          <Labelled label="Why">
            <input
              className={INPUT}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          </Labelled>
        </div>
        <Button type="submit" disabled={value.trim() === ''}>
          Add to the list
        </Button>
      </form>
      <form
        aria-label="Update the list"
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          void act(async () => `${count((await manage.updatePackages(url)).added, 'line')} added.`);
        }}
      >
        <Labelled
          label="Address of a longer list"
          hint="https only. Hawkeye calls it when you ask."
        >
          <input
            className={`${INPUT} font-mono`}
            type="url"
            placeholder="https://"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
          />
        </Labelled>
        <Button type="submit" disabled={url.trim() === ''}>
          Update from it
        </Button>
      </form>
      {said && (
        <p role="status" className="text-sm text-hawk-text">
          {said}
        </p>
      )}
    </div>
  );
}
