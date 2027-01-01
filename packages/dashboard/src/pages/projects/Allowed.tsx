/** What a person allowed in the project on the screen, beyond one exact action. */

import { useState } from 'react';
import type { AuditEntry } from '../../api';
import { ProvenButton } from '../../components/Proven';
import { Button, Choice, Empty, Fold, INPUT, Labelled, Panel, Tag } from '../../components/ui';
import { manage, type AllowedData } from '../../manage';
import { count, moment } from '../../protection';
import { useProtection } from '../../state';

interface Props {
  data: AllowedData;
  onDone: () => Promise<void>;
}

export function Trust({ data: { trust }, onDone }: Props) {
  const { can, run } = useProtection();
  if (trust.needed.length === 0) return null;
  return (
    <Panel title="Settings that would lower the protection">
      <div className="space-y-3 px-5 py-4 text-sm text-hawk-text">
        <p className="flex flex-wrap items-center gap-2">
          <Tag tone={trust.trusted ? 'neutral' : 'warn'}>
            {trust.trusted ? 'Accepted' : 'Ignored'}
          </Tag>
          {trust.trusted
            ? 'A person accepted them. If one changes, they are ignored again.'
            : 'They come from a file of the project, so they count for nothing until you accept them.'}
        </p>
        <ul className="list-disc space-y-1 pl-5">
          {trust.needed.map((item) => (
            <li key={item} className="break-words font-mono text-xs leading-5">
              {item}
            </li>
          ))}
        </ul>
        {!trust.trusted && can('admin') && (
          <ProvenButton
            look="danger"
            why="Agents then have more freedom in this project, exactly as the list says."
            onConfirm={async (code) => {
              const worked = await run(() => manage.trust(trust.hash, code));
              await onDone();
              return worked;
            }}
          >
            Accept these settings
          </ProvenButton>
        )}
      </div>
    </Panel>
  );
}

const HOURS = [1, 2, 4, 8];

export function WorkSession({ data: { work, mostHours }, onDone }: Props) {
  const { can, run } = useProtection();
  const [hours, setHours] = useState(1);
  const [why, setWhy] = useState('');
  return (
    <Panel title="Work without questions">
      <div className="space-y-4 px-5 py-4 text-sm text-hawk-text">
        {work?.open ? (
          <div className="flex flex-wrap items-center gap-3">
            <Tag tone="warn">Open</Tag>
            <span className="min-w-0 flex-1 basis-60">
              Until {moment(work.work.until)}, by {work.work.by}
              {work.work.why && `: ${work.work.why}`}
            </span>
            {can('operator') && (
              <Button look="primary" onClick={() => void run(manage.stopWork).then(() => onDone())}>
                Ask me again
              </Button>
            )}
          </div>
        ) : (
          <>
            <p className="text-hawk-text2">
              For a time, Hawkeye lets through what it would have asked you, in this project only,
              and writes it down. What it refuses stays refused. Your own rules, the budget, a
              freeze, the infrastructure tools and a text that gives orders to the agent are still
              asked.
            </p>
            {can('admin') && (
              <>
                <div className="flex flex-wrap items-end gap-4">
                  <Choice
                    label="How long"
                    value={hours}
                    options={HOURS.filter((h) => h <= mostHours).map((value) => ({
                      value,
                      label: count(value, 'hour'),
                    }))}
                    onChange={setHours}
                  />
                  <div className="min-w-0 flex-1 basis-60">
                    <Labelled label="What you are doing, for the journal">
                      <input
                        className={INPUT}
                        maxLength={300}
                        value={why}
                        onChange={(event) => setWhy(event.target.value)}
                      />
                    </Labelled>
                  </div>
                </div>
                <ProvenButton
                  why={`For ${count(hours, 'hour')}, a risky action that Hawkeye would have asked about runs by itself.`}
                  onConfirm={async (code) => {
                    const worked = await run(() => manage.startWork(hours, why, code));
                    await onDone();
                    return worked;
                  }}
                >
                  Stop asking me
                </ProvenButton>
              </>
            )}
          </>
        )}
      </div>
      {work && (
        <>
          <Passed title="Let through without a question" list={work.through} />
          <Passed title="Refused all the same" list={work.refused} />
        </>
      )}
    </Panel>
  );
}

function Passed({ title, list }: { title: string; list: AuditEntry[] }) {
  return (
    <Fold title={title} aside={list.length}>
      <ul className="max-h-72 space-y-2 overflow-auto px-5 pb-4 text-sm">
        {list.length === 0 && <li className="text-hawk-text2">Nothing, in the last session.</li>}
        {list.slice(-100).map((entry) => (
          <li key={entry.seq}>
            <code className="block break-words font-mono text-xs text-hawk-text">
              {entry.action}
            </code>
            <span className="text-xs text-hawk-text2">
              {moment(entry.time)}. {entry.reason}
            </span>
          </li>
        ))}
      </ul>
    </Fold>
  );
}

export function Permissions({ data: { grants, approvals }, onDone }: Props) {
  const { can, run } = useProtection();
  const take = (id: string) =>
    can('operator') && (
      <Button onClick={() => void run(() => manage.revoke(id)).then(() => onDone())}>
        Take back
      </Button>
    );
  return (
    <Panel title="Allowed from now on">
      {grants.length + approvals.length === 0 && (
        <Empty title="Nothing is allowed in advance">
          When you answer a request for the whole project or the whole session, it is listed here.
        </Empty>
      )}
      <ul>
        {grants.map((g) => (
          <li key={g.id} className="row flex flex-wrap items-center gap-3 px-5 py-3 text-sm">
            <span className="min-w-0 flex-1 basis-60">
              <span className="block break-words text-hawk-text">
                {g.kind === 'text' ? `Harmless text: ${g.label}` : `May send data to ${g.label}`}
              </span>
              <span className="text-hawk-text2">
                {g.by}, until {g.until.slice(0, 10)}
              </span>
            </span>
            {take(g.id)}
          </li>
        ))}
        {approvals.map((a) => (
          <li key={a.id} className="row flex flex-wrap items-center gap-3 px-5 py-3 text-sm">
            <span className="min-w-0 flex-1 basis-60">
              <code className="block break-words font-mono text-xs text-hawk-text">{a.action}</code>
              <span className="text-hawk-text2">
                {a.decidedBy},{' '}
                {a.scope === 'always' ? 'always in this project' : 'until the end of the session'}
              </span>
            </span>
            {take(a.id)}
          </li>
        ))}
      </ul>
    </Panel>
  );
}
