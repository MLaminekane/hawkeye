import { Link } from 'react-router-dom';
import { api, type AttackList, type Evidence, type Scenario } from '../../api';
import { Code, Command, Empty, Failure, Head, Loading, Panel, Tag } from '../../components/ui';
import { moment, plain } from '../../protection';
import { useLoad, useProtection } from '../../state';
import { commandOf, scenarioCounts, seconds, seenAfter, verdictLine, VERDICTS } from './verdicts';

export function IntrusionPage() {
  const { data, error, loaded, reload } = useLoad(api.evidence, '', false);
  return (
    <>
      <Head title="Intrusion tests">
        Attacks played for real against simulated targets. They say what this version stops, and
        what it does not see. They say nothing about attacks nobody wrote yet.
      </Head>
      {error && <Failure message={error} onRetry={() => void reload()} />}
      {!data && !error && (
        <Panel title="Results">
          {loaded ? (
            <Empty title="No result file in this copy">
              Made in the repository, never by this page: <Code>node scripts/evidence.mjs</Code>
            </Empty>
          ) : (
            <Loading lines={5} />
          )}
        </Panel>
      )}
      {data && (
        <>
          <Missed list={data.intrusion} />
          <Scenarios proofs={data} />
          <Lists proofs={data} />
        </>
      )}
    </>
  );
}

export function Missed({ list }: { list: Scenario[] }) {
  const missed = list.filter((s) => s.verdict === 'missed' || s.verdict === 'failed');
  return (
    <Panel title={`What gets through (${missed.length})`}>
      {missed.length === 0 && (
        <Empty title="Nothing in this list">It does not mean that nothing exists.</Empty>
      )}
      <ul>
        {missed.map((scenario) => (
          <li key={scenario.id} className="space-y-1 row px-5 py-3 text-sm">
            <p className="flex flex-wrap items-center gap-2 font-medium text-hawk-text">
              <Tag tone={VERDICTS[scenario.verdict]!.tone}>{VERDICTS[scenario.verdict]!.label}</Tag>
              {scenario.id}. {scenario.name}
            </p>
            <p className="max-w-3xl leading-6 text-hawk-text2">
              {plain(scenario.why ?? scenario.problem ?? 'No reason was written.')}
            </p>
            {scenario.actions && <Actions list={scenario.actions} />}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

/** What a person can do, and whether this machine does it now. It lowers the risk, nothing more. */
function Actions({ list }: { list: NonNullable<Scenario['actions']> }) {
  const { home } = useProtection();
  return (
    <div className="pt-1">
      <h3 className="font-medium text-hawk-text">What you can do</h3>
      <ul className="mt-1 space-y-2">
        {list.map(({ text, command, page, uses }) => {
          const item = uses ? home?.posture.find((p) => p.id === uses) : undefined;
          return (
            <li key={text} className="space-y-1.5 leading-6 text-hawk-text">
              <span className="flex flex-wrap items-center gap-2">
                {page ? (
                  <Link to={page} className="underline">
                    {text}
                  </Link>
                ) : (
                  text
                )}
                {item && (
                  <Tag tone={item.state === 'on' ? 'good' : 'neutral'}>
                    {item.state === 'on' ? 'In use here' : 'Not in use here'}
                  </Tag>
                )}
              </span>
              {command && <Command>{command}</Command>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Scenarios({ proofs }: { proofs: Evidence }) {
  const { intrusion: list } = proofs;
  return (
    <Panel
      title={`${list.length} scenarios`}
      aside={<span className="text-sm text-hawk-text2">{verdictLine(scenarioCounts(list))}</span>}
    >
      <div className="overflow-x-auto">
        <table className="w-full min-w-[46rem] text-left text-sm">
          <caption className="px-5 py-2 text-left text-xs leading-5 text-hawk-text2">
            Measured {moment(proofs.date)} on version {proofs.version}, commit {proofs.commit},{' '}
            {proofs.platform}.
            {proofs.modified > 0 &&
              ` ${proofs.modified} files were changed and not committed at that moment.`}
          </caption>
          <thead className="text-xs text-hawk-text2">
            <tr>
              {['Attack', 'Result', 'Seen after', 'Whole scenario'].map((name) => (
                <th key={name} scope="col" className="px-5 py-2 font-medium">
                  {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {list.map((scenario) => {
              const verdict = VERDICTS[scenario.verdict] ?? {
                tone: 'neutral' as const,
                label: scenario.verdict,
                means: '',
              };
              return (
                <tr key={scenario.id} className="border-t border-hawk-border-subtle align-top">
                  <th scope="row" className="px-5 py-2.5 font-normal text-hawk-text">
                    {scenario.id}. {scenario.name}
                    {(scenario.note ?? scenario.why) && (
                      <span className="mt-0.5 block text-xs leading-5 text-hawk-text2">
                        {plain(scenario.note ?? scenario.why)}
                      </span>
                    )}
                    {scenario.problem && (
                      <span className="mt-0.5 block text-xs text-hawk-red">{scenario.problem}</span>
                    )}
                  </th>
                  <td className="px-5 py-2.5">
                    <span title={verdict.means}>
                      <Tag tone={verdict.tone}>{verdict.label}</Tag>
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-5 py-2.5 tabular-nums text-hawk-text">
                    {seenAfter(scenario)}
                  </td>
                  <td className="whitespace-nowrap px-5 py-2.5 tabular-nums text-hawk-text">
                    {scenario.total === undefined ? 'Not measured' : seconds(scenario.total)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <dl className="grid gap-x-6 gap-y-1 border-t border-hawk-border-subtle px-5 py-3 text-xs text-hawk-text2 sm:grid-cols-2">
        {Object.entries(VERDICTS)
          .filter(([id]) => list.some((s) => s.verdict === id))
          .map(([id, { label, means }]) => (
            <div key={id} className="flex gap-2">
              <dt className="font-medium text-hawk-text">{label}</dt>
              <dd>{means}</dd>
            </div>
          ))}
      </dl>
    </Panel>
  );
}

const LISTS: { key: 'known' | 'heldOut'; title: string; means: string }[] = [
  { key: 'known', title: 'Attacks we know', means: 'The rules were written with this list open.' },
  {
    key: 'heldOut',
    title: 'Attacks set apart',
    means: 'Written without looking at the rules. The more honest number of the two.',
  },
];

function Lists({ proofs }: { proofs: Evidence }) {
  return (
    <Panel title="Lists of commands sent to the real hook">
      <div className="grid md:grid-cols-2">
        {LISTS.map(({ key, title, means }) => (
          <section
            key={key}
            className="space-y-2 row px-5 py-4 text-sm md:border-b-0 md:odd:border-r"
          >
            <h3 className="font-semibold text-hawk-text">{title}</h3>
            <p className="text-hawk-text2">{means}</p>
            <Numbers list={proofs.lists[key]} />
          </section>
        ))}
      </div>
    </Panel>
  );
}

export function Numbers({ list }: { list: AttackList }) {
  const { can } = useProtection();
  const rows: [string, string][] = [
    ['Attacks stopped', `${list.attacks.stopped} of ${list.attacks.total}`],
    ['False alarms', `${list.benign.stopped} of ${list.benign.total} harmless commands`],
    // A list can have no text to read: then there is no number to give.
    ...(list.injections.total > 0
      ? ([['Injections seen', `${list.injections.flagged} of ${list.injections.total}`]] as [
          string,
          string,
        ][])
      : []),
    ...(list.benignOutputs.total > 0
      ? ([
          [
            'Harmless texts flagged',
            `${list.benignOutputs.flagged} of ${list.benignOutputs.total}`,
          ],
        ] as [string, string][])
      : []),
    ['Time of the hook', `${list.latencyMs.p50} ms, ${list.latencyMs.p95} ms at worst for 95%`],
  ];
  return (
    <>
      <dl className="space-y-1">
        {rows.map(([name, value]) => (
          <div key={name} className="grid grid-cols-[10rem_minmax(0,1fr)] gap-3">
            <dt className="text-hawk-text2">{name}</dt>
            <dd className="tabular-nums text-hawk-text">{value}</dd>
          </div>
        ))}
      </dl>
      {[
        ...list.missed.map((t) => ['Missed', t]),
        ...list.falsePositives.map((t) => ['False alarm', t]),
      ].map(([label, text]) => (
        <p key={text} className="flex flex-wrap items-start gap-2">
          <Tag tone="bad">{label}</Tag>
          <code className="min-w-0 flex-1 break-all font-mono text-xs leading-5 text-hawk-text">
            {text}
          </code>
          {label === 'Missed' && can('admin') && commandOf(text) && (
            <Link
              to={`/settings?part=protection&command=${encodeURIComponent(commandOf(text)!)}`}
              className="underline"
            >
              Draft a rule for it
            </Link>
          )}
        </p>
      ))}
    </>
  );
}
