import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type Incident, type MachineData, type Program, type SentinelData } from '../../api';
import {
  Command,
  Button,
  ButtonLink,
  ConfirmButton,
  Empty,
  Facts,
  Fold,
  INPUT,
  Panel,
  Tag,
} from '../../components/ui';
import { ago, count, moment } from '../../protection';
import { useProtection } from '../../state';
import {
  PURPOSE,
  sentLine,
  SEVERITY,
  SOURCE,
  SOURCE_NAMES,
  startedBy,
  summary,
  VERDICT,
  watchLine,
} from './words';

type Done = () => Promise<void>;

export function Safety({ data, onDone }: { data: SentinelData; onDone: Done }) {
  const { machine } = data;
  return (
    <>
      <Summary data={data} />
      <Incidents list={machine.incidents} onDone={onDone} />
      <Programs machine={machine} />
      <div className="grid items-start gap-8 lg:grid-cols-2 lg:gap-6">
        <Agents machine={machine} />
        <Callers machine={machine} />
      </div>
      <Trackers machine={machine} />
      <Seen machine={machine} />
      <KnownList list={data.known} onDone={onDone} />
    </>
  );
}

export function Summary({ data: { machine, alerts } }: { data: SentinelData }) {
  const { tone, label, text } = summary(machine);
  return (
    <Panel title="In short">
      <div className="space-y-3 px-5 py-4 text-sm text-hawk-text">
        <p className="flex flex-wrap items-center gap-2 text-base">
          <Tag tone={tone}>{label}</Tag> {text}
        </p>
        <p className="text-hawk-text2">{watchLine(machine)}</p>
        {!machine.watch.running && (
          <>
            <p className="text-hawk-text2">
              The monitor watches all the time. It only reads, and needs no administrator right.
            </p>
            <ButtonLink to="/settings?part=tools" look="plain">
              Start the monitor
            </ButtonLink>
          </>
        )}
        <p className="text-hawk-text2">
          {alerts > 0
            ? `${count(alerts, 'address', 'addresses')} told when something serious is found.`
            : 'Nobody is told outside of this page: no address for alerts in your own settings file.'}{' '}
          Nothing is ever stopped by itself.
        </p>
      </div>
    </Panel>
  );
}

function Incidents({ list, onDone }: { list: Incident[]; onDone: Done }) {
  const open = list.filter((i) => i.status === 'open');
  const closed = list.filter((i) => i.status === 'closed');
  if (list.length === 0) return null;
  return (
    <Panel title={`To look at (${open.length})`}>
      {open.length === 0 && (
        <p className="px-5 py-3 text-sm text-hawk-text2">Everything has an answer.</p>
      )}
      {open.map((item) => (
        <IncidentCard key={item.id} item={item} onDone={onDone} />
      ))}
      {closed.length > 0 && (
        <Fold title="Answered" aside={String(closed.length)}>
          <ul className="space-y-2 px-5 pb-4 text-sm">
            {closed.slice(0, 50).map((i) => (
              <li key={i.id} className="text-hawk-text">
                {i.title}
                <span className="block text-hawk-text2">
                  {i.closed!.by}, {moment(i.closed!.at)}
                  {i.closed!.note && `: ${i.closed!.note}`}
                </span>
              </li>
            ))}
          </ul>
        </Fold>
      )}
    </Panel>
  );
}

export function IncidentCard({ item, onDone }: { item: Incident; onDone: Done }) {
  const { can, run } = useProtection();
  const [note, setNote] = useState('');
  const act = (action: 'close' | 'known' | 'pause' | 'continue') => () =>
    void run(() => api.answer(item.id, action, note ? { note } : {})).then(onDone);
  const { tone, label } = SEVERITY[item.severity];
  return (
    <article className="row space-y-3 px-5 py-4 text-sm text-hawk-text">
      <header className="flex flex-wrap items-center gap-2">
        <Tag tone={tone}>{label}</Tag>
        <h3 className="min-w-0 break-words text-base font-medium">{item.title}</h3>
        {item.paused && <Tag tone="warn">Paused</Tag>}
      </header>
      <p className="max-w-3xl leading-6">{item.why}</p>
      <p className="max-w-3xl leading-6 text-hawk-text2">
        <strong className="font-medium text-hawk-text">When it is harmless.</strong> {item.normal}
      </p>
      {item.steps.length > 0 && (
        <div>
          <h4 className="font-medium">What to do</h4>
          <ol className="mt-1 list-decimal space-y-2 pl-5 leading-6">
            {item.steps.map((step) => (
              <li key={step.text}>
                {step.text}
                {step.command && <Command>{step.command}</Command>}
              </li>
            ))}
          </ol>
        </div>
      )}
      <details>
        <summary className="cursor-pointer text-hawk-text2 hover:text-hawk-text">
          Details, seen {ago(item.last)}
          {item.times > 1 && `, ${item.times} times since ${moment(item.first)}`}
        </summary>
        <div className="pt-2">
          <Facts rows={Object.entries(item.facts)} />
          <Link to={`/journal?event=${item.entry}`} className="underline">
            Entry {item.entry} of the journal
          </Link>
        </div>
      </details>
      {can('operator') && (
        <div className="flex flex-wrap items-center gap-2">
          <input
            className={`${INPUT} max-w-64`}
            value={note}
            maxLength={500}
            placeholder="A word for later (optional)"
            aria-label="Note"
            onChange={(event) => setNote(event.target.value)}
          />
          {item.process &&
            (item.paused ? (
              <Button onClick={act('continue')}>Let it go on</Button>
            ) : (
              <ConfirmButton
                question="Stop this program without closing it?"
                onConfirm={act('pause')}
              >
                Pause
              </ConfirmButton>
            ))}
          {!item.paused && <Button onClick={act('close')}>It is dealt with</Button>}
          {can('admin') && item.key !== '*' && !item.paused && (
            <ConfirmButton
              look="plain"
              question="Say nothing more about exactly this, for 90 days?"
              onConfirm={act('known')}
            >
              I know this
            </ConfirmButton>
          )}
        </div>
      )}
    </article>
  );
}

function ProgramList({ list }: { list: Program[] }) {
  return (
    <ul className="max-h-96 space-y-2 overflow-auto px-5 pb-4 text-sm">
      {list.map((p) => (
        <li key={p.path} className="text-hawk-text">
          {p.name}
          {p.by && <span className="text-hawk-text2">, made by {p.by}</span>}
          {p.reasons.length > 0 && (
            <span className="block text-hawk-text2">{p.reasons.join(' ')}</span>
          )}
          <span className="block break-all font-mono text-xs text-hawk-text2">{p.path}</span>
        </li>
      ))}
    </ul>
  );
}

const ORDER = ['suspicious', 'look', 'unsigned', 'fine'] as const;

export function Programs({ machine: { findings } }: { machine: MachineData }) {
  if (!findings) return null;
  const { programs, guards, rights } = findings;
  return (
    <Panel
      title="Programs"
      aside={<span className="text-xs text-hawk-text2">Read {moment(findings.time)}</span>}
    >
      <p className="px-5 py-3 text-sm text-hawk-text2">
        Every program that runs or starts by itself, except the parts of the system. The signature
        says who made it, not what it does: a known maker can also make a bad program.
      </p>
      {ORDER.map((verdict) => {
        const list = programs.filter((p) => p.verdict === verdict);
        // Zero suspicious is an answer. Zero of the others is noise.
        if (list.length === 0)
          return verdict === 'suspicious' ? (
            <p
              key={verdict}
              className="row flex justify-between px-5 py-2.5 text-sm text-hawk-text"
            >
              {VERDICT[verdict].label} <span className="text-hawk-text2">None found</span>
            </p>
          ) : null;
        return (
          <Fold key={verdict} title={VERDICT[verdict].label} aside={String(list.length)}>
            <ProgramList list={list} />
          </Fold>
        );
      })}
      {!rights && (
        <p className="row px-5 py-3 text-sm text-hawk-text2">
          <strong className="font-medium text-hawk-text">
            Who may record your screen or read your keyboard is not known.
          </strong>{' '}
          macOS only shows this list to a program with Full Disk Access. You can read it yourself in
          System Settings, Privacy &amp; Security: Screen Recording, Input Monitoring and
          Accessibility.
        </p>
      )}
      {guards && (
        <Fold
          title="Protections of macOS"
          aside={`${guards.filter((g) => g.on).length} of ${guards.length} on`}
        >
          <ul className="space-y-2 px-5 pb-4 text-sm">
            {guards.map((g) => (
              <li key={g.id} className="flex flex-wrap items-center gap-2 text-hawk-text">
                <Tag tone={g.on === null ? 'neutral' : g.on ? 'good' : 'warn'}>
                  {g.on === null ? 'Not known' : g.on ? 'On' : 'Off'}
                </Tag>
                {g.label}
                <span className="text-hawk-text2">{g.detail}</span>
              </li>
            ))}
          </ul>
        </Fold>
      )}
    </Panel>
  );
}

export function Agents({ machine: { findings } }: { machine: MachineData }) {
  return (
    <Panel title="Who uses your agents">
      {!findings || findings.agents.length === 0 ? (
        <Empty title={findings ? 'No agent was running' : 'Not read yet'}>
          Claude Code, Codex and others: which program started them, and whether they ask before
          they act.
        </Empty>
      ) : (
        <ul>
          {findings.agents.map((a) => (
            <li key={a.pid} className="row space-y-1 px-5 py-3 text-sm text-hawk-text">
              <span className="flex flex-wrap items-center gap-2">
                {a.name}
                {a.verdict !== 'fine' && (
                  <Tag tone={VERDICT[a.verdict].tone}>{VERDICT[a.verdict].label}</Tag>
                )}
                {a.neverAsks && <Tag tone="warn">Never asks</Tag>}
                {a.checked === false && <Tag tone="neutral">Not checked by Hawkeye</Tag>}
              </span>
              <span className="block break-words text-hawk-text2">
                {startedBy(a.chain)}
                {a.verdict !== 'fine' && `. ${a.reasons.join(' ')}`}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="row px-5 py-3 text-xs leading-5 text-hawk-text2">
        A program that starts an agent and ends between two looks is not here. The hooks see its
        actions, in the projects where they are installed.
      </p>
    </Panel>
  );
}

export function Callers({ machine: { callers } }: { machine: MachineData }) {
  return (
    <Panel title="Connected to other machines">
      {!callers || callers.length === 0 ? (
        <Empty title={callers ? 'No program was connected' : 'Not read yet'} />
      ) : (
        <ul className="max-h-[28rem] overflow-auto">
          {callers.map((c) => (
            <li key={c.path} className="row px-5 py-2.5 text-sm text-hawk-text">
              {c.name}
              <span className="text-hawk-text2">
                , {count(c.hosts, 'machine')}, {c.ports.length === 1 ? 'port' : 'ports'}{' '}
                {c.ports.join(', ')}
              </span>
              <span className="block break-all font-mono text-xs text-hawk-text2">{c.path}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="row px-5 py-3 text-xs leading-5 text-hawk-text2">
        At the last look. Hawkeye does not keep the addresses, and does not read what is sent.
      </p>
    </Panel>
  );
}

export function Trackers({ machine: { apps } }: { machine: MachineData }) {
  const list = (apps ?? []).filter((a) => a.trackers.length > 0);
  return (
    <Panel title="Who your applications talk to">
      {list.length === 0 ? (
        <Empty title={apps ? 'No known tracker found' : 'Not read yet'}>
          {apps
            ? `${count(apps.length, 'application')} read. A company that is not in our list is not seen.`
            : 'Companies that receive data from inside your applications, also behind another name.'}
        </Empty>
      ) : (
        <ul>
          {list.map(({ app, trackers }) => (
            <li key={app} className="row px-5 py-3 text-sm text-hawk-text">
              <h3 className="font-medium">{app}</h3>
              <ul className="mt-2 space-y-3">
                {trackers.map((t) => (
                  <li key={t.host}>
                    <span className="flex flex-wrap items-center gap-2">
                      {t.company}
                      <span className="text-hawk-text2">{PURPOSE[t.purpose]}</span>
                      {t.target && <Tag tone="warn">Hidden name</Tag>}
                      {t.sent.length > 0 && <Tag tone={t.target ? 'bad' : 'warn'}>Personal</Tag>}
                    </span>
                    <span className="block text-hawk-text2">{sentLine(t)}</span>
                    <span className="block break-all font-mono text-xs text-hawk-text2">
                      {t.host}
                      {t.target && ` → ${t.target}`}
                    </span>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
      <p className="row px-5 py-3 text-xs leading-5 text-hawk-text2">
        Read from what applications keep on the disk. An extension or a page opened in the
        application counts too. Hawkeye reports it and does not block it.
      </p>
    </Panel>
  );
}

const NOT_SEEN: [string, string][] = [
  [
    'Malware that hides in the system',
    'A program with administrator rights can lie to Hawkeye. A real security product looks from inside the system: Apple must allow it.',
  ],
  [
    'What lasts less than ten seconds',
    'The machine is read again and again, not at each event. A quick theft can pass between two looks.',
  ],
  [
    'A new flaw while it is used',
    'Only what comes after can show: a server that opens a shell, a program that calls out. If nothing unusual follows, nothing is seen.',
  ],
  [
    'What a normal program does with your files',
    'Hawkeye does not see which files a program reads. Only contained sessions limit it.',
  ],
  [
    'What an application sends',
    'Only addresses still in a cache are read, for applications built with web technology. A company can also pass your data on from its own servers. A server can turn on hidden code without any update.',
  ],
  ['Files that do not run', 'A bad file that nobody opened yet is not looked for.'],
];

function Seen({ machine: { sources, watch } }: { machine: MachineData }) {
  return (
    <Panel title="What is seen, and what is not">
      <ul>
        {(sources ?? []).map((s) => (
          <li key={s.id} className="row px-5 py-3 text-sm">
            <span className="flex flex-wrap items-center gap-2 text-hawk-text">
              <Tag tone={SOURCE[s.state].tone}>{SOURCE[s.state].label}</Tag>
              {SOURCE_NAMES[s.id] ?? s.id}
            </span>
            <span className="block pt-1 leading-6 text-hawk-text2">{s.detail}</span>
          </li>
        ))}
      </ul>
      {watch.holes.length > 0 && (
        <Fold title="When nobody watched, 7 days" aside={String(watch.holes.length)}>
          <ul className="max-h-60 space-y-1 overflow-auto px-5 pb-4 text-sm text-hawk-text">
            {watch.holes.map((h) => (
              <li key={h.from}>
                {moment(h.from)} to {moment(h.to)}
                <span className="text-hawk-text2">
                  {h.why === 'off' ? ', the monitor was off' : ', the computer probably slept'}
                </span>
              </li>
            ))}
          </ul>
        </Fold>
      )}
      <h3 className="row px-5 pt-5 text-base font-medium text-hawk-text">Not seen</h3>
      <dl className="space-y-3 px-5 py-4 text-sm">
        {NOT_SEEN.map(([name, why]) => (
          <div key={name} className="grid gap-x-4 sm:grid-cols-[16rem_minmax(0,1fr)]">
            <dt className="font-medium text-hawk-text">{name}</dt>
            <dd className="leading-6 text-hawk-text2">{why}</dd>
          </div>
        ))}
      </dl>
    </Panel>
  );
}

function KnownList({ list, onDone }: { list: SentinelData['known']; onDone: Done }) {
  const { can, run } = useProtection();
  if (list.length === 0) return null;
  return (
    <Panel title="What you said is normal">
      <ul>
        {list.map((k) => (
          <li
            key={k.rule + k.key}
            className="row flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-sm"
          >
            <span className="min-w-0 break-all text-hawk-text">
              {k.key}
              <span className="block text-hawk-text2">
                {k.by}, until {moment(k.until)}
                {k.note && `: ${k.note}`}
              </span>
            </span>
            {can('admin') && (
              <Button onClick={() => void run(() => api.forgetKnown(k.rule, k.key)).then(onDone)}>
                Report it again
              </Button>
            )}
          </li>
        ))}
      </ul>
    </Panel>
  );
}
