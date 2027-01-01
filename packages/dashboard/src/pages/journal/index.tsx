import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, type JournalCheck } from '../../api';
import {
  Button,
  ButtonLink,
  Choice,
  Code,
  Command,
  Copy,
  Failure,
  Head,
  Loading,
  Panel,
  Tag,
} from '../../components/ui';
import { moment } from '../../protection';
import { useLoad, useProtection } from '../../state';
import { Incident } from './Incident';
import { readBlocks, readSpans, type Block } from './blocks';
import { CheckCopy, Raw, Sent } from './Copies';
import { save } from './save';

const DAY = 24 * 60 * 60_000;

export function JournalPage() {
  const [params, setParams] = useSearchParams();
  const event = params.get('event') ?? '';
  const { can } = useProtection();
  return (
    <>
      <Head
        title="Journal and proofs"
        aside={
          <ButtonLink look="plain" to="/activity?show=all">
            Search it
          </ButtonLink>
        }
      >
        Everything that was decided, by whom and why. Each entry carries the hash of the one before:
        changing an old one breaks the chain.
      </Head>
      <Incident event={event} onChoose={(wanted) => setParams(wanted ? { event: wanted } : {})} />
      <div className="grid items-start gap-8 lg:grid-cols-2 lg:gap-6">
        <Integrity />
        <Export />
      </div>
      <Report />
      <Sent />
      {can('admin') && <Raw />}
      <CheckCopy />
      <p className="text-sm text-hawk-text2">
        What was tried against this version, and what got through:{' '}
        <Link to="/intrusion" className="underline">
          intrusion tests
        </Link>
        .
      </p>
    </>
  );
}

function Integrity() {
  const { run } = useProtection();
  const [check, setCheck] = useState<JournalCheck | null>(null);
  const [busy, setBusy] = useState(false);
  const verify = async () => {
    setBusy(true);
    await run(async () => setCheck(await api.verifyJournal()));
    setBusy(false);
  };
  return (
    <Panel title="Is it intact?">
      <div className="space-y-3 px-5 py-4 text-sm">
        <Button look="primary" disabled={busy} onClick={() => void verify()}>
          {busy ? 'Reading every entry' : 'Verify the journal'}
        </Button>
        <div role="status">{check ? <Verdict check={check} /> : null}</div>
        <p className="text-xs leading-5 text-hawk-text2">
          It proves that nobody changed an entry without redoing the chain. A program with full
          access to this account could redo it: only a copy on another machine, with the team server
          or an export, shows that.
        </p>
      </div>
    </Panel>
  );
}

export function Verdict({ check }: { check: JournalCheck }) {
  return (
    <p className="flex flex-wrap items-center gap-2 text-hawk-text">
      <Tag tone={check.ok ? 'good' : 'bad'}>{check.ok ? 'Intact' : 'Changed'}</Tag>
      <span className="min-w-0 break-words">
        {check.ok
          ? `${check.entries.toLocaleString()} entries read again, all in order.`
          : `${check.problem}. Nothing after that point can be trusted.`}{' '}
        <span className="text-hawk-text2">{moment(check.time)}</span>
      </span>
    </p>
  );
}

function Export() {
  const { run } = useProtection();
  const [days, setDays] = useState(30);
  const [made, setMade] = useState<{ name: string; entries: number; key: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const make = () =>
    run(async () => {
      const since = days > 0 ? new Date(Date.now() - days * DAY).toISOString() : undefined;
      const { text, entries, key, problem: found } = await api.exportJournal(since);
      const name = `hawkeye-journal-${new Date().toISOString().slice(0, 10)}.jsonl`;
      save(name, text, 'application/x-ndjson');
      setMade({ name, entries, key });
      setProblem(found);
    });
  return (
    <Panel title="Give it to somebody">
      <div className="space-y-3 px-5 py-4 text-sm text-hawk-text">
        <div className="flex flex-wrap items-center gap-2">
          <Choice
            label="Period"
            value={days}
            options={[
              { value: 7, label: '7 days' },
              { value: 30, label: '30 days' },
              { value: 0, label: 'Everything' },
            ]}
            onChange={setDays}
          />
          <Button onClick={() => void make()}>Export, signed</Button>
        </div>
        {made ? (
          <div role="status" className="space-y-2">
            <p>
              {made.entries.toLocaleString()} entries in <code>{made.name}</code>. Its key:
            </p>
            <Command>{made.key}</Command>
            <p className="text-hawk-text2">
              Give the key by another way than the file, otherwise both could be replaced. Whoever
              receives them checks the copy on this same page, or with{' '}
              <Code>hawkeye journal verify</Code>.
            </p>
            {problem && (
              <p className="text-hawk-red">
                Written in the file too: the journal was changed. {problem}
              </p>
            )}
          </div>
        ) : (
          <p className="text-xs leading-5 text-hawk-text2">
            One line for each entry, signed with the key of this machine. It holds commands and file
            names of your projects; known secrets are masked.
          </p>
        )}
      </div>
    </Panel>
  );
}

function Report() {
  const [days, setDays] = useState(7);
  const { data, error, reload } = useLoad(() => api.report(days), String(days), false);
  return (
    <Panel
      title="Report in plain words"
      aside={
        <span className="flex flex-wrap items-center gap-2">
          <Choice
            label="Period of the report"
            value={days}
            options={[
              { value: 7, label: 'Week' },
              { value: 30, label: 'Month' },
            ]}
            onChange={setDays}
          />
          {data && <Copy text={data.text} />}
        </span>
      }
    >
      {error && <Failure message={error} onRetry={() => void reload()} />}
      {!data && !error && <Loading lines={5} />}
      {data && (
        <div className="max-h-[36rem] space-y-3 overflow-auto px-5 py-4 text-sm leading-6 text-hawk-text">
          {readBlocks(data.text).map((block, i) => (
            <Part key={i} block={block} />
          ))}
        </div>
      )}
      <p className="border-t border-hawk-border-subtle px-5 py-2 text-xs text-hawk-text2">
        Counted from the journal, without any language model.
      </p>
    </Panel>
  );
}

function Words({ text }: { text: string }) {
  return readSpans(text).map((span, i) =>
    span.code ? <Code key={i}>{span.text}</Code> : <span key={i}>{span.text}</span>,
  );
}

function Part({ block }: { block: Block }) {
  if (block.kind === 'title')
    return (
      <h3 className={block.level === 1 ? 'text-base font-semibold' : 'pt-2 font-semibold'}>
        <Words text={block.text} />
      </h3>
    );
  if (block.kind === 'list')
    return (
      <ul className="list-disc space-y-0.5 pl-5">
        {block.items.map((item, i) => (
          <li key={i} className="break-words">
            <Words text={item} />
          </li>
        ))}
      </ul>
    );
  if (block.kind === 'text')
    return (
      <p className="break-words">
        <Words text={block.text} />
      </p>
    );
  return (
    <div className="overflow-x-auto">
      <table className="text-left tabular-nums">
        <thead className="text-xs text-hawk-text2">
          <tr>
            {block.head.map((name) => (
              <th key={name} scope="col" className="pr-6 font-medium">
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {block.rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) => (
                <td key={j} className="py-0.5 pr-6">
                  <Words text={cell} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
