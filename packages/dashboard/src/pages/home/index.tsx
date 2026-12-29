import type { Coverage, Evidence, HomeData, PostureItem } from '../../api';
import { Entry } from '../../components/Entry';
import { FreezeButton, StopButton } from '../../components/Freeze';
import { Icon, Shield, Sign } from '../../components/icons';
import { Request } from '../../components/Request';
import {
  ButtonLink,
  Command,
  Empty,
  Failure,
  Folder,
  Loading,
  More,
  Panel,
  Tag,
} from '../../components/ui';
import { count, COVER, LEVELS, moment, POSTURE } from '../../protection';
import { useProtection } from '../../state';
import { scenarioCounts, verdictLine } from '../intrusion/verdicts';

const SHOWN = 3;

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
      {/* The requests are just below: a button that leads to them would say it twice. */}
      {!(home.next.page === '/approvals' && home.approvals.length > 0) && <Next step={home.next} />}
      <Covered coverage={home.coverage} />
      <Panel
        title={`Waiting for a person (${home.approvals.length})`}
        aside={<More to="/approvals">All approvals</More>}
      >
        {home.approvals.length === 0 ? (
          <p className="px-5 py-3 text-sm text-hawk-text2">
            Nothing to approve. What the hooks refuse until a person agrees appears here.
            {home.coverage.covers.some((c) => c.id === 'infrastructure' && c.state !== 'held') &&
              ' Infrastructure commands never wait today.'}
          </p>
        ) : (
          home.approvals
            .slice(0, SHOWN)
            .map((item, i) => <Request key={item.id} item={item} open={i === 0} />)
        )}
        {home.approvals.length > SHOWN && (
          <p className="px-5 py-3">
            <More to="/approvals">{count(home.approvals.length - SHOWN, 'other request')}</More>
          </p>
        )}
      </Panel>
      <div className="grid items-start gap-8 xl:grid-cols-[minmax(0,5fr)_minmax(0,4fr)] xl:gap-6">
        <div className="min-w-0 space-y-8">
          <Panel title="Latest decisions" aside={<More to="/activity">All activity</More>}>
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
  // "Protected: Claude Code" already starts with the word: the word becomes the title.
  const [, who] = state.title.split(`${label}: `);
  return (
    <section
      aria-label="State of the protection"
      className="flex flex-wrap items-center justify-between gap-x-6 gap-y-5"
    >
      <div className="flex min-w-0 flex-1 basis-80 items-center gap-5">
        <Shield tone={tone} />
        <div className="min-w-0">
          {!who && <Tag tone={tone}>{label}</Tag>}
          <h1 className="break-words text-3xl font-bold tracking-tight text-hawk-text">
            {who ? label : state.title}
          </h1>
          <p className="mt-1 break-words text-[0.9375rem] leading-6 text-hawk-text2">
            {who && <span className="text-hawk-text">{who}. </span>}
            {state.reason}
          </p>
          <p className="mt-0.5 text-[0.8125rem] text-hawk-text3">
            <Folder path={home.project} />
            {', '}
            {state.since ? `since ${moment(state.since)}` : 'nobody recorded since when'}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <FreezeButton />
        <StopButton />
      </div>
    </section>
  );
}

/** What is held today and what is not: installed and holding are two different things. */
export function Covered({ coverage }: { coverage: Coverage }) {
  return (
    <Panel title="What is covered now" aside={<More to="/policy">Path to blocking</More>}>
      <p className="border-b border-hawk-border-subtle px-5 py-3 text-sm text-hawk-text">
        {coverage.mode}
      </p>
      <ul>
        {coverage.covers.map(({ id, label, state, detail }) => (
          <li key={id} className="row flex flex-wrap items-baseline gap-x-4 gap-y-1 px-5 py-3">
            <span className="w-32 shrink-0">
              <Tag tone={COVER[state].tone}>{COVER[state].label}</Tag>
            </span>
            <span className="min-w-0 flex-1 basis-72 text-sm">
              <span className="block font-medium text-hawk-text">{label}</span>
              <span className="block text-hawk-text2">{detail}</span>
            </span>
          </li>
        ))}
      </ul>
      <details className="border-t border-hawk-border-subtle">
        <summary className="flex cursor-pointer items-center justify-between gap-3 px-5 py-3 text-sm font-medium text-hawk-text hover:bg-hawk-text/4 focus-visible:-outline-offset-3">
          Blind spots ({coverage.blind.length})
          <Icon name="chevron" className="chevron h-5 w-5" />
        </summary>
        <ul className="list-disc space-y-1.5 pb-4 pl-10 pr-5 text-sm text-hawk-text">
          {coverage.blind.map((sentence) => (
            <li key={sentence}>{sentence}</li>
          ))}
        </ul>
      </details>
    </Panel>
  );
}

function Next({ step }: { step: HomeData['next'] }) {
  return (
    <section
      aria-label="Next step"
      className="card flex flex-wrap items-center justify-between gap-4 px-5 py-4"
    >
      <div className="min-w-0 flex-1 basis-72">
        <p className="text-[0.9375rem] font-semibold text-hawk-text">{step.title}</p>
        <p className="mt-0.5 text-sm text-hawk-text2">{step.why}</p>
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
      title="Protections, one by one"
      aside={
        <span className="text-xs text-hawk-text2">
          {items.length - holes} of {items.length} on
        </span>
      }
    >
      <ul>
        {items.map((item) => (
          <li key={item.id} className="row">
            <details>
              <summary className="flex cursor-pointer items-start gap-3 px-5 py-3 transition-colors hover:bg-hawk-surface2/60 focus-visible:-outline-offset-3">
                <Sign tone={POSTURE[item.state].tone} className="mt-0.5 h-4 w-4" />
                <span className="min-w-0 flex-1 text-[0.8125rem] leading-5">
                  <span className="flex justify-between gap-3">
                    <span className="text-sm font-medium text-hawk-text">{item.label}</span>
                    <span className="text-hawk-text2">{POSTURE[item.state].label}</span>
                  </span>
                  <span className="block text-hawk-text2">{item.detail}</span>
                  {item.gap && <span className="mt-0.5 block text-hawk-text">{item.gap}</span>}
                </span>
                <Icon name="chevron" className="chevron mt-0.5 h-4 w-4 text-hawk-text3" />
              </summary>
              <div className="px-5 pb-4 pl-12">
                {item.page ? (
                  <More to={item.page}>Open the page</More>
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
        <p className="border-t border-hawk-border-subtle px-5 py-2 text-xs text-hawk-text2">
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
    <Panel title="Proofs" aside={<More to="/intrusion">Details</More>}>
      <dl className="space-y-1.5 px-5 py-3 text-sm">
        {rows.map(([name, value]) => (
          <div key={name} className="grid grid-cols-[8rem_minmax(0,1fr)] gap-3">
            <dt className="text-hawk-text2">{name}</dt>
            <dd className="tabular-nums text-hawk-text">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="border-t border-hawk-border-subtle px-5 py-2 text-xs text-hawk-text2">
        Measured {moment(proofs.date)} on version {proofs.version}, commit {proofs.commit}, against
        simulated targets.
        {proofs.runs && ` This machine runs ${proofs.runs}: these numbers are not about it.`}
      </p>
    </Panel>
  );
}
