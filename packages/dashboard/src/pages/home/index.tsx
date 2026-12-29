import { Link } from 'react-router-dom';
import type { Evidence, HomeData, PostureItem } from '../../api';
import { Entry } from '../../components/Entry';
import { FreezeButton, StopButton } from '../../components/Freeze';
import { Request } from '../../components/Request';
import {
  ButtonLink,
  Command,
  Empty,
  Failure,
  Loading,
  Panel,
  Tag,
  type Tone,
} from '../../components/ui';
import { count, LEVELS, moment, POSTURE } from '../../protection';
import { useProtection } from '../../state';
import { scenarioCounts, verdictLine } from '../intrusion/verdicts';

const EDGE: Record<Tone, string> = {
  good: 'border-l-hawk-green',
  warn: 'border-l-hawk-amber',
  bad: 'border-l-hawk-red',
  neutral: 'border-l-hawk-border',
};
const SHOWN = 3;
const more = 'text-sm text-hawk-text2 underline hover:text-hawk-text';

export function HomePage() {
  const { home, error, reload } = useProtection();
  if (!home)
    return error ? (
      <Failure message={error} onRetry={() => void reload()} />
    ) : (
      <Panel title="Control room">
        <Loading lines={6} />
      </Panel>
    );
  return (
    <>
      <State home={home} />
      <Next step={home.next} />
      <Panel
        title={`Waiting for a person (${home.approvals.length})`}
        aside={
          <Link to="/approvals" className={more}>
            All approvals
          </Link>
        }
      >
        {home.approvals.length === 0 ? (
          <p className="px-4 py-3 text-sm text-hawk-text2">
            Nothing to approve. Risky actions appear here before they run.
          </p>
        ) : (
          home.approvals.slice(0, SHOWN).map((item) => <Request key={item.id} item={item} />)
        )}
        {home.approvals.length > SHOWN && (
          <p className="px-4 py-3">
            <Link to="/approvals" className={more}>
              {count(home.approvals.length - SHOWN, 'other request')}
            </Link>
          </p>
        )}
      </Panel>
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="space-y-4">
          <Panel
            title="Latest decisions"
            aside={
              <Link to="/activity" className={more}>
                All activity
              </Link>
            }
          >
            {home.decisions.length === 0 ? (
              <Empty title="No decision yet">
                Plain actions without any risk are kept with their session. Here come those that
                were blocked, asked about, or run on your infrastructure.
              </Empty>
            ) : (
              home.decisions.map((entry) => <Entry key={entry.seq} entry={entry} />)
            )}
          </Panel>
          <Proofs proofs={home.proofs} />
        </div>
        <Posture items={home.posture} lastContact={home.lastContact} />
      </div>
    </>
  );
}

export function State({ home }: { home: HomeData }) {
  const { state } = home;
  const { tone, label } = LEVELS[state.level];
  return (
    <section
      aria-label="State of the protection"
      className={`rounded-xl border border-l-4 border-hawk-border-subtle bg-hawk-surface px-4 py-4 ${EDGE[tone]}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 max-w-2xl flex-1 basis-72">
          <Tag tone={tone}>{label}</Tag>
          <h1 className="mt-2 break-words text-xl font-semibold text-hawk-text">{state.title}</h1>
          <p className="mt-1 break-words text-sm leading-6 text-hawk-text2">{state.reason}</p>
          <p className="mt-1 text-xs text-hawk-text3">
            {state.since ? `Since ${moment(state.since)}` : 'Nobody recorded when it began'}
            {' · '}
            <span className="break-all font-mono">{home.project}</span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <FreezeButton />
          <StopButton />
        </div>
      </div>
    </section>
  );
}

function Next({ step }: { step: HomeData['next'] }) {
  return (
    <section
      aria-label="Next step"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-hawk-border-subtle bg-hawk-surface px-4 py-3"
    >
      <div className="min-w-0 flex-1 basis-72">
        <p className="text-sm font-semibold text-hawk-text">
          <span className="font-normal text-hawk-text2">Next: </span>
          {step.title}
        </p>
        <p className="text-sm text-hawk-text2">{step.why}</p>
      </div>
      {step.command ? (
        <Command>{step.command}</Command>
      ) : (
        step.page && <ButtonLink to={step.page}>Open</ButtonLink>
      )}
    </section>
  );
}

function Posture({ items, lastContact }: { items: PostureItem[]; lastContact: string | null }) {
  const holes = items.filter((i) => i.state !== 'on').length;
  return (
    <Panel
      title="What protects, and what does not"
      aside={
        <span className="text-xs text-hawk-text2">
          {items.length - holes} of {items.length} on
        </span>
      }
    >
      <ul>
        {items.map((item) => (
          <li key={item.id} className="border-b border-hawk-border-subtle last:border-b-0">
            <details>
              <summary className="flex cursor-pointer items-start gap-3 px-4 py-2.5 hover:bg-hawk-surface2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-hawk-orange">
                <span className="w-20 shrink-0">
                  <Tag tone={POSTURE[item.state].tone}>{POSTURE[item.state].label}</Tag>
                </span>
                <span className="min-w-0 flex-1 text-sm">
                  <span className="block font-medium text-hawk-text">{item.label}</span>
                  <span className="block text-hawk-text2">{item.detail}</span>
                  {item.gap && <span className="block text-hawk-text">{item.gap}</span>}
                </span>
              </summary>
              <div className="px-4 pb-3">
                {item.page ? (
                  <Link to={item.page} className={more}>
                    Open the page
                  </Link>
                ) : item.command ? (
                  <Command>{item.command}</Command>
                ) : (
                  <span className="text-sm text-hawk-text2">Nothing to do.</span>
                )}
              </div>
            </details>
          </li>
        ))}
      </ul>
      {lastContact && (
        <p className="border-t border-hawk-border-subtle px-4 py-2 text-xs text-hawk-text2">
          Last contact of the team: {moment(lastContact)}
        </p>
      )}
    </Panel>
  );
}

/** Numbers of one version on one day. They say nothing about attacks nobody wrote yet. */
export function Proofs({ proofs }: { proofs: Evidence | null }) {
  if (!proofs)
    return (
      <Panel title="Proofs">
        <Empty title="Not measured">
          This copy has no result file. In the repository: <code>node scripts/evidence.mjs</code>
        </Empty>
      </Panel>
    );
  const { tests, lists } = proofs;
  const counts = scenarioCounts(proofs.intrusion);
  const wrong = lists.known.benign.stopped + lists.heldOut.benign.stopped;
  const harmless = lists.known.benign.total + lists.heldOut.benign.total;
  const rows: [string, string][] = [
    ['Intrusions', verdictLine(counts)],
    ['Attacks we know', `${lists.known.attacks.stopped} of ${lists.known.attacks.total} stopped`],
    [
      'Attacks set apart',
      `${lists.heldOut.attacks.stopped} of ${lists.heldOut.attacks.total} stopped`,
    ],
    ['False alarms', `${wrong} of ${harmless} harmless commands stopped`],
    ['Tests', `${tests.passed} passed, ${tests.failed} failed, ${tests.skipped} skipped`],
  ];
  return (
    <Panel
      title="Proofs"
      aside={
        <Link to="/intrusion" className={more}>
          Details
        </Link>
      }
    >
      <dl className="space-y-1.5 px-4 py-3 text-sm">
        {rows.map(([name, value]) => (
          <div key={name} className="grid grid-cols-[8rem_minmax(0,1fr)] gap-3">
            <dt className="text-hawk-text2">{name}</dt>
            <dd className="tabular-nums text-hawk-text">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="border-t border-hawk-border-subtle px-4 py-2 text-xs text-hawk-text2">
        Measured {moment(proofs.date)} on version {proofs.version}, commit {proofs.commit}, against
        simulated targets.
        {proofs.runs && ` This machine runs ${proofs.runs}: these numbers are not about it.`}
      </p>
    </Panel>
  );
}
