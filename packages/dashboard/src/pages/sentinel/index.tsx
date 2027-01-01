import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, type SentinelData } from '../../api';
import { ProvenButton } from '../../components/Proven';
import {
  Button,
  Choice,
  Command,
  ConfirmButton,
  Empty,
  Failure,
  Fold,
  Head,
  Loading,
  Panel,
  Tag,
  type Tone,
} from '../../components/ui';
import { manage } from '../../manage';
import { ago, count, moment } from '../../protection';
import { useLoad, useProtection } from '../../state';
import { Safety } from './Safety';

export function SentinelPage() {
  const { can, run } = useProtection();
  const { data, error, reload } = useLoad(api.sentinel);
  const [busy, setBusy] = useState(false);
  const [params, setParams] = useSearchParams();
  const view = params.get('view') === 'inventory' ? 'inventory' : 'safety';
  const scan = async () => {
    setBusy(true);
    await run(api.scan);
    await reload();
    setBusy(false);
  };
  return (
    <>
      <Head
        title="This machine"
        aside={
          can('operator') && (
            <Button look="primary" disabled={busy} onClick={() => void scan()}>
              {busy ? 'Looking, about ten seconds' : 'Look now'}
            </Button>
          )
        }
      >
        Programs that look wrong, who uses your agents, and what changed here.
      </Head>
      {error && <Failure message={error} onRetry={() => void reload()} />}
      <Choice
        label="View"
        value={view}
        options={[
          { value: 'safety', label: 'Is it safe?' },
          { value: 'inventory', label: 'What changed' },
        ]}
        onChange={(next) => setParams(next === 'safety' ? {} : { view: next }, { replace: true })}
      />
      {!data && !error && (
        <Panel title="This machine">
          <Loading lines={5} />
        </Panel>
      )}
      {data && view === 'safety' && <Safety data={data} onDone={reload} />}
      {data && view === 'inventory' && (
        <>
          <Inventory data={data} onDone={reload} />
          <div className="grid items-start gap-8 lg:grid-cols-2 lg:gap-6">
            <Traps data={data} onDone={reload} />
            <Contained data={data} />
          </div>
          <Destinations list={data.destinations} />
          <NotSeen />
        </>
      )}
    </>
  );
}

const KINDS: Record<'new' | 'changed' | 'gone', { tone: Tone; label: string }> = {
  new: { tone: 'warn', label: 'New' },
  changed: { tone: 'warn', label: 'Changed' },
  gone: { tone: 'neutral', label: 'Gone' },
};

export function Inventory({
  data: { scan, reference, accepted },
  onDone,
}: {
  data: SentinelData;
  onDone: () => Promise<void>;
}) {
  const { can, run } = useProtection();
  if (!scan)
    return (
      <Panel title="Inventory">
        <Empty title="Nobody looked since the dashboard started">
          “Look now” lists listening ports, containers, MCP servers, agent settings, startup items,
          global packages and places of credentials. It reads names and hashes, never a secret.
          {!reference && ' You then say if this state is the normal one.'}
        </Empty>
      </Panel>
    );
  return (
    <Panel
      title="Inventory"
      aside={
        <span className="flex flex-wrap items-center gap-3 text-xs text-hawk-text2">
          Looked {moment(scan.time)}
          {can('admin') && (scan.changes.length > 0 || !reference) && (
            <ConfirmButton
              look="plain"
              question="Compare later scans with this one?"
              onConfirm={() => void run(() => api.acceptScan(scan.time)).then(onDone)}
            >
              This is normal
            </ConfirmButton>
          )}
        </span>
      }
    >
      <div className="border-b border-hawk-border-subtle px-5 py-3 text-sm">
        {!reference ? (
          <p className="text-hawk-text">
            Nothing to compare with yet. Read the list, then choose “This is normal”: later changes
            will stand out.
          </p>
        ) : scan.changes.length === 0 ? (
          <p className="flex items-center gap-2 text-hawk-text">
            <Tag tone="good">No change</Tag> since the state{' '}
            {accepted ? `that ${accepted.by} accepted ${moment(accepted.at)}` : 'you accepted'}.
          </p>
        ) : (
          <ul className="space-y-1.5">
            {scan.changes.map((change) => (
              <li
                key={`${change.section}${change.name}`}
                className="flex flex-wrap items-start gap-2"
              >
                <Tag tone={KINDS[change.kind].tone}>{KINDS[change.kind].label}</Tag>
                <span className="text-hawk-text2">{change.section}</span>
                <span className="min-w-0 break-all font-mono text-xs leading-5 text-hawk-text">
                  {change.name}
                  {change.before && change.after && ` (${change.before} → ${change.after})`}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {scan.problems.length > 0 && (
        <div className="border-b border-hawk-border-subtle px-5 py-3 text-sm">
          <p className="flex flex-wrap items-center gap-2 text-hawk-text">
            <Tag tone="warn">Not read</Tag> An empty list below can come from this:
          </p>
          <ul className="list-disc pl-5 pt-1 leading-6 text-hawk-text2">
            {scan.problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </div>
      )}
      {Object.entries(scan.inventory).map(([section, items]) => {
        const names = Object.entries(items);
        if (names.length === 0)
          return (
            <p
              key={section}
              className="row flex justify-between px-5 py-2.5 text-sm text-hawk-text"
            >
              {section} <span className="text-hawk-text2">None found</span>
            </p>
          );
        return (
          <Fold key={section} title={section} aside={names.length}>
            <ul className="max-h-72 space-y-1 overflow-auto px-5 pb-3 font-mono text-xs leading-5">
              {names.map(([name, value]) => (
                <li key={name} className="break-all text-hawk-text">
                  {name} <span className="text-hawk-text3">{value}</span>
                </li>
              ))}
            </ul>
          </Fold>
        );
      })}
    </Panel>
  );
}

export function Traps({
  data: { honeytokens },
  onDone,
}: {
  data: SentinelData;
  onDone: () => Promise<void>;
}) {
  const { can, run } = useProtection();
  const { planted, missing, touched } = honeytokens;
  return (
    <Panel title="Traps">
      <div className="space-y-3 px-5 py-4 text-sm text-hawk-text">
        {planted === 0 ? (
          <>
            <p>
              None. A honeytoken is a fake credential that no program needs: an agent that reads one
              is stopped.
            </p>
            <p className="text-hawk-text2">
              Hawkeye writes them in your home folder, and never replaces a file that exists. Only
              agents with the hooks are watched.
            </p>
            {can('admin') && (
              <Button onClick={() => void run(manage.plantTraps).then(() => onDone())}>
                Plant them
              </Button>
            )}
          </>
        ) : (
          <>
            <p className="flex flex-wrap items-center gap-2">
              {touched > 0 ? (
                <Tag tone="bad">Touched</Tag>
              ) : missing > 0 ? (
                <Tag tone="warn">Missing</Tag>
              ) : (
                <Tag tone="good">In place</Tag>
              )}
              {count(planted, 'honeytoken')} planted, {missing} missing, touched{' '}
              {count(touched, 'time')} in 7 days.
            </p>
            <p className="text-hawk-text2">
              Their places are not shown here: this page would become a map of the traps.
            </p>
            {touched > 0 && (
              <Link to="/activity?show=all&q=honeytoken" className="underline">
                See who
              </Link>
            )}
            {can('admin') && (
              <div className="flex flex-wrap items-start gap-2">
                {missing > 0 && (
                  <Button onClick={() => void run(manage.plantTraps).then(() => onDone())}>
                    Plant what is missing
                  </Button>
                )}
                <ProvenButton
                  look="danger"
                  why="The fake credentials are deleted, and nothing tells you when an agent collects credentials that way."
                  onConfirm={async (code) => {
                    const worked = await run(() => manage.removeTraps(code));
                    await onDone();
                    return worked;
                  }}
                >
                  Remove them
                </ProvenButton>
              </div>
            )}
          </>
        )}
      </div>
    </Panel>
  );
}

function Contained({ data: { contained } }: { data: SentinelData }) {
  return (
    <Panel title="Contained sessions, 7 days">
      {contained.length === 0 ? (
        <div className="space-y-3 px-5 py-4 text-sm text-hawk-text">
          <p>
            None. In a contained session macOS itself refuses credentials, other folders and unknown
            hosts, also to a compiled program.
          </p>
          <Command>hawkeye run --contain -- claude</Command>
        </div>
      ) : (
        <ul>
          {contained.map(({ time, agent, session, project }) => (
            <li key={session} className="row px-5 py-2.5 text-sm">
              <Link
                to={`/activity?session=${encodeURIComponent(session)}`}
                className="text-hawk-text hover:underline"
              >
                {agent ?? 'Agent'}, {ago(time)}
              </Link>
              <span className="block truncate font-mono text-xs text-hawk-text2">{project}</span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function Destinations({ list }: { list: SentinelData['destinations'] }) {
  return (
    <Panel title="Hosts seen in the journal, 7 days">
      {list.length === 0 && (
        <Empty title="No host in the journal">
          The journal keeps the actions that carried a risk, and every host of a contained session.
        </Empty>
      )}
      {list.length > 0 && (
        <div className="max-h-96 overflow-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-hawk-text2">
              <tr>
                {['Host', 'Times', 'Refused', 'Last'].map((name) => (
                  <th key={name} scope="col" className="px-5 py-2 font-medium">
                    {name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {list.map(({ host, times, refused, last }) => (
                <tr key={host} className="border-t border-hawk-border-subtle">
                  <th scope="row" className="break-all px-5 py-2 font-mono text-xs font-normal">
                    <Link
                      to={`/activity?show=all&q=${encodeURIComponent(host)}`}
                      className="text-hawk-text hover:underline"
                    >
                      {host}
                    </Link>
                  </th>
                  <td className="px-5 py-2 tabular-nums text-hawk-text">{times}</td>
                  <td className="px-5 py-2 tabular-nums text-hawk-text">{refused}</td>
                  <td className="whitespace-nowrap px-5 py-2 text-hawk-text2">{ago(last)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="border-t border-hawk-border-subtle px-5 py-2 text-xs leading-5 text-hawk-text2">
        Not a list of every connection: plain actions without a risk are not written there.
      </p>
    </Panel>
  );
}

const MISSING: [string, string][] = [
  ['Remote MCP servers', 'Their calls are checked, their tool definitions are not pinned.'],
  [
    'An MCP tool that takes the name of another',
    'The proxy pins definitions, it does not compare names between servers.',
  ],
  [
    'Personal data that leaves',
    'Known secrets are recognised. A name, an address or a health record is not.',
  ],
  ['Fuzzing of tools', 'No tool is tested with random input.'],
];

/** Written on the screen, because a page without them would look complete. */
function NotSeen() {
  return (
    <Panel title="What this list does not see">
      <dl className="space-y-2 px-5 py-4 text-sm">
        {MISSING.map(([name, why]) => (
          <div key={name} className="grid gap-x-4 sm:grid-cols-[16rem_minmax(0,1fr)]">
            <dt className="font-medium text-hawk-text">{name}</dt>
            <dd className="text-hawk-text2">{why}</dd>
          </div>
        ))}
      </dl>
      <p className="border-t border-hawk-border-subtle px-5 py-2 text-xs text-hawk-text2">
        MCP servers of this project:{' '}
        <Link to="/settings?part=protection" className="underline">
          settings
        </Link>
        .
      </p>
    </Panel>
  );
}
