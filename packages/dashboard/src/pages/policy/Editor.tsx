import { useMemo, useState } from 'react';
import { api, type GovernorData, type PolicyCheck } from '../../api';
import {
  Button,
  Choice,
  ConfirmButton,
  Empty,
  INPUT,
  Labelled,
  Panel,
  Tag,
} from '../../components/ui';
import { count, moment } from '../../protection';
import { useProtection } from '../../state';
import { DECISIONS, diffLines, hunks } from './text';

/** Write, see what changes, see what it would have done, then apply. In that order. */
export function Editor({
  data,
  source,
  onChange,
  onClose,
}: {
  data: GovernorData;
  source: string;
  onChange: (source: string) => void;
  onClose: () => void;
}) {
  const { run } = useProtection();
  const [checked, setChecked] = useState<{ source: string; result: PolicyCheck } | null>(null);
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState('');
  const before = data.active?.source ?? '';
  const changes = useMemo(() => hunks(diffLines(before, source)), [before, source]);
  // An answer about another text says nothing about this one.
  const result = checked?.source === source ? checked.result : null;
  const ready = result?.valid && !result.needsSignature && (!data.needsCode || code !== '');

  const look = async () => {
    setBusy(true);
    await run(async () => setChecked({ source, result: await api.checkPolicy(source) }));
    setBusy(false);
  };
  const starts = [
    ...(data.active ? [{ value: data.active.source, label: 'In force' }] : []),
    ...(data.file && !data.file.same ? [{ value: data.file.source, label: 'hawkeye.yaml' }] : []),
    { value: data.template, label: 'Template' },
  ];

  return (
    <Panel title="Change the policy" aside={<Button onClick={onClose}>Close</Button>}>
      <div className="space-y-4 px-4 py-4">
        <div className="flex flex-wrap items-center gap-3 text-sm text-hawk-text2">
          Start from
          <Choice label="Start from" value={source} options={starts} onChange={onChange} />
        </div>
        <textarea
          aria-label="Text of the policy"
          rows={18}
          spellCheck={false}
          className={`${INPUT} font-mono text-xs leading-5`}
          value={source}
          onChange={(event) => onChange(event.target.value)}
        />
        <p className="text-xs leading-5 text-hawk-text2">
          Applying changes this machine. It does not write <code>hawkeye.yaml</code>: keep that file
          in Git so that a colleague can review it.
          {data.signers.length > 0 &&
            ` This machine only accepts a policy signed by ${data.signers.join(', ')}: paste the signed file made by hawkeye governor sign.`}
        </p>
        <Changes lines={changes} first={!data.active} />
        <Button
          look={result ? 'plain' : 'primary'}
          disabled={busy || source.trim() === ''}
          onClick={() => void look()}
        >
          {busy ? 'Reading the journal' : 'Check and simulate'}
        </Button>
        {result && <Impact result={result} />}
        {result?.valid && (
          <div className="flex flex-wrap items-end gap-3 border-t border-hawk-border-subtle pt-4">
            {data.needsCode && (
              <Labelled label="Your approval code">
                <input
                  className={INPUT}
                  type="password"
                  autoComplete="off"
                  value={code}
                  onChange={(event) => setCode(event.target.value)}
                />
              </Labelled>
            )}
            <ConfirmButton
              look="primary"
              disabled={!ready}
              question={
                result.mode === 'enforce'
                  ? 'Agents will be asked and refused for real. Apply?'
                  : 'It will only observe. Apply?'
              }
              onConfirm={() =>
                void run(() =>
                  api.applyPolicy(source, data.active?.number ?? null, code || undefined),
                ).then((worked) => {
                  setCode('');
                  if (worked) onClose();
                })
              }
            >
              Apply as version {(data.versions[0]?.number ?? data.active?.number ?? 0) + 1}
            </ConfirmButton>
          </div>
        )}
      </div>
    </Panel>
  );
}

const MARKS = { same: ' ', added: '+', removed: '-' };
const LOOK = {
  same: 'text-hawk-text2',
  added: 'bg-hawk-green/10 text-hawk-text',
  removed: 'bg-hawk-red/10 text-hawk-text',
};

export function Changes({ lines, first }: { lines: ReturnType<typeof hunks>; first: boolean }) {
  if (first)
    return (
      <p className="text-sm text-hawk-text2">
        Nothing to compare with: no policy was applied on this machine yet.
      </p>
    );
  const changed = lines.filter((line) => line && line.kind !== 'same').length;
  if (changed === 0)
    return <p className="text-sm text-hawk-text2">The same text as the version in force.</p>;
  return (
    <div>
      <p className="text-xs text-hawk-text2">
        {count(changed, 'line')} changed, compared with the version in force
      </p>
      <pre className="mt-1 max-h-72 overflow-auto rounded-lg border border-hawk-border-subtle bg-hawk-surface2/50 py-2 font-mono text-xs leading-5">
        {lines.map((line, i) =>
          line ? (
            <span key={i} className={`block whitespace-pre-wrap px-3 ${LOOK[line.kind]}`}>
              {MARKS[line.kind]} {line.text}
            </span>
          ) : (
            <span key={i} className="block px-3 text-hawk-text3">
              …
            </span>
          ),
        )}
      </pre>
    </div>
  );
}

export function Impact({ result }: { result: PolicyCheck }) {
  if (!result.valid)
    return (
      <div role="alert" className="space-y-1 text-sm">
        <Tag tone="bad">Cannot be applied</Tag>
        <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-5 text-hawk-text">
          {result.problem}
        </pre>
      </div>
    );
  const { impact, days, warnings, needsSignature, signedBy } = result;
  return (
    <div role="status" className="space-y-3 text-sm text-hawk-text">
      <p className="flex flex-wrap items-center gap-2">
        <Tag tone="good">Valid</Tag>
        {signedBy && `Signed by ${signedBy}.`}{' '}
        {result.mode === 'enforce' ? 'It asks and refuses for real.' : 'It only observes.'}
      </p>
      {needsSignature && (
        <p className="text-hawk-red">
          This machine only accepts a policy signed by {needsSignature.join(', ')}.
        </p>
      )}
      {warnings.length > 0 && (
        <ul className="space-y-1">
          {warnings.map((text) => (
            <li key={text} className="flex gap-2">
              <Tag tone="warn">Warning</Tag>
              <span className="min-w-0 break-words">{text}</span>
            </li>
          ))}
        </ul>
      )}
      {impact.total === 0 ? (
        <Empty title="Nothing to simulate with">
          No governed command in the journal during the last {days} days.
        </Empty>
      ) : (
        <>
          <p className="tabular-nums">
            With the {count(impact.total, 'governed command')} of the last {days} days: {''}
            {impact.allowed} would go through, {impact.asked} would wait for a person,{' '}
            {impact.refused} would be refused. {count(impact.changed.length, 'answer')} would
            change.
          </p>
          <ul className="max-h-72 overflow-auto rounded-lg border border-hawk-border-subtle">
            {impact.changed.map((item) => (
              <li
                key={`${item.time}${item.action}`}
                className="space-y-1 border-b border-hawk-border-subtle px-3 py-2 last:border-b-0"
              >
                <code className="block break-words font-mono text-xs">{item.action}</code>
                <span className="flex flex-wrap items-center gap-2 text-xs text-hawk-text2">
                  <Tag tone={DECISIONS[item.before].tone}>{DECISIONS[item.before].label}</Tag>
                  <span aria-label="becomes">→</span>
                  <Tag tone={DECISIONS[item.after].tone}>{DECISIONS[item.after].label}</Tag>
                  {item.environment}, {moment(item.time)}. {item.source}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
