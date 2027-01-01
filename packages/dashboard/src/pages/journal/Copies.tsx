/** What left this machine, the journal for another tool, and a copy somebody gave you. */

import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Button,
  Choice,
  Empty,
  Failure,
  INPUT,
  Labelled,
  Loading,
  Panel,
  Tag,
} from '../../components/ui';
import { manage, type CopyCheck, type SentLine } from '../../manage';
import { count, moment } from '../../protection';
import { useLoad, useProtection } from '../../state';
import { bytes } from '../settings/status';
import { save } from './save';

const PERIODS = [
  { value: 7, label: 'Week' },
  { value: 30, label: 'Month' },
];

export function Sent() {
  const [days, setDays] = useState(7);
  const { data, error, reload } = useLoad(() => manage.sent(days), String(days), false);
  return (
    <Panel
      title="What left, and for whom"
      aside={
        <Choice label="Period of what left" value={days} options={PERIODS} onChange={setDays} />
      }
    >
      {error && <Failure message={error} onRetry={() => void reload()} />}
      {!data && !error && <Loading />}
      {data && <SentList lines={data} />}
    </Panel>
  );
}

export function SentList({ lines }: { lines: SentLine[] }) {
  if (lines.length === 0)
    return (
      <Empty title="Nothing was counted">
        Only a contained session counts what leaves. The other agents can send without being counted
        here: the hooks only read their commands.
      </Empty>
    );
  return (
    <ul>
      {lines.map((line) => (
        <li
          key={`${line.decision} ${line.address}`}
          className="row flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-2.5 text-sm"
        >
          <span className="w-20">
            <Tag tone={line.decision === 'deny' ? 'bad' : 'neutral'}>
              {line.decision === 'deny' ? 'Refused' : 'Sent'}
            </Tag>
          </span>
          <span className="min-w-0 flex-1 basis-60 break-all text-hawk-text">{line.address}</span>
          <span className="text-hawk-text2">
            {bytes(line.bytes)}, {count(line.requests, 'request')},{' '}
            {line.model
              ? 'the model'
              : line.found.length > 0
                ? line.found.join(', ')
                : line.read
                  ? 'no code, no key'
                  : 'not read'}
          </span>
          {line.entries[0] !== undefined && (
            <Link to={`/journal?event=${line.entries[0]}`} className="link">
              #{line.entries[0]}
            </Link>
          )}
        </li>
      ))}
    </ul>
  );
}

const FORMATS = [
  { value: 'jsonl', label: 'JSON lines' },
  { value: 'ocsf', label: 'OCSF' },
  { value: 'otlp', label: 'OpenTelemetry' },
];

export function Raw() {
  const { run } = useProtection();
  const [format, setFormat] = useState('jsonl');
  const [days, setDays] = useState(30);
  const [said, setSaid] = useState<number | null>(null);
  return (
    <Panel title="For your SIEM or your logs">
      <div className="space-y-3 px-5 py-4 text-sm text-hawk-text">
        <div className="flex flex-wrap items-center gap-2">
          <Choice label="Format" value={format} options={FORMATS} onChange={setFormat} />
          <Choice
            label="Period of the file"
            value={days}
            options={[...PERIODS, { value: 0, label: 'Everything' }]}
            onChange={setDays}
          />
          <Button
            onClick={() =>
              void run(async () => {
                const { text, count: lines } = await manage.rawJournal(format, days);
                save(`hawkeye-audit.${format === 'otlp' ? 'json' : 'jsonl'}`, text);
                setSaid(lines);
              })
            }
          >
            Save it
          </Button>
        </div>
        {said !== null && <p role="status">{count(said, 'line')} saved.</p>}
        <p className="text-xs leading-5 text-hawk-text2">
          Not signed: to give it to somebody, use the signed copy. To send it all the time, add a
          SIEM address to the alerts.
        </p>
      </div>
    </Panel>
  );
}

export function CheckCopy() {
  const { can, run } = useProtection();
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [key, setKey] = useState('');
  const [result, setResult] = useState<CopyCheck | null>(null);
  if (!can('operator')) return null;
  return (
    <Panel title="Check a copy somebody gave you">
      <form
        aria-label="Check a copy"
        className="space-y-3 px-5 py-4 text-sm"
        onSubmit={(event) => {
          event.preventDefault();
          void run(async () => setResult(await manage.checkCopy(file!.text, key.trim())));
        }}
      >
        <input
          type="file"
          accept=".jsonl"
          aria-label="Signed file"
          className="text-hawk-text2"
          onChange={(event) => {
            const chosen = event.target.files?.[0];
            setResult(null);
            void chosen?.text().then((text) => setFile({ name: chosen.name, text }));
          }}
        />
        <Labelled
          label="Key of the machine that wrote it"
          hint="Received by another way than the file."
        >
          <input
            className={`${INPUT} font-mono`}
            autoComplete="off"
            spellCheck={false}
            value={key}
            onChange={(event) => setKey(event.target.value)}
          />
        </Labelled>
        <Button type="submit" disabled={!file}>
          Check it
        </Button>
        {result && <CopyVerdict check={result} sure={key.trim() !== ''} />}
      </form>
    </Panel>
  );
}

export function CopyVerdict({ check, sure }: { check: CopyCheck; sure: boolean }) {
  if (!check.ok)
    return (
      <p role="status" className="text-hawk-text">
        <Tag tone="bad">Not valid</Tag> {check.problem}
      </p>
    );
  return (
    <div role="status" className="space-y-1 text-hawk-text">
      <p>
        <Tag tone={check.before || !sure ? 'warn' : 'good'}>
          {sure ? 'Valid' : 'Valid, from an unknown machine'}
        </Tag>{' '}
        {check.entries.toLocaleString()} entries, nothing changed since {check.machine} wrote it
        {check.created && ` ${moment(check.created)}`}.
      </p>
      {check.before && (
        <p className="text-hawk-red">The journal was already changed then. {check.before}</p>
      )}
      {!sure && (
        <p className="break-all text-hawk-text2">
          Signed by {check.key}. Compare it with the key you were given.
        </p>
      )}
    </div>
  );
}
