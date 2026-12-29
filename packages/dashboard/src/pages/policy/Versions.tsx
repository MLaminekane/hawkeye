import { useMemo, useState } from 'react';
import { api, type GovernorData } from '../../api';
import { Button, ConfirmButton, Empty, INPUT, Labelled, Panel, Tag } from '../../components/ui';
import { moment } from '../../protection';
import { useProtection } from '../../state';
import { Changes } from './Editor';
import { diffLines, hunks } from './text';

export function Versions({ data }: { data: GovernorData }) {
  const { can, run } = useProtection();
  const [open, setOpen] = useState<{ number: number; source: string } | null>(null);
  const [code, setCode] = useState('');
  const lines = useMemo(
    () => (open ? hunks(diffLines(data.active?.source ?? '', open.source)) : []),
    [open, data.active],
  );
  const show = (number: number) =>
    open?.number === number
      ? setOpen(null)
      : void run(async () => setOpen({ number, ...(await api.policyVersion(number)) }));
  return (
    <Panel title={`Versions (${data.versions.length})`}>
      {data.versions.length === 0 && (
        <Empty title="No version yet">Each applied policy is kept, and can come back.</Empty>
      )}
      <ul>
        {data.versions.map((version) => {
          const active = version.number === data.active?.number;
          return (
            <li
              key={version.number}
              className="space-y-3 border-b border-hawk-border-subtle px-4 py-3 last:border-b-0"
            >
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
                <span className="font-medium tabular-nums text-hawk-text">
                  Version {version.number}
                </span>
                {active && <Tag tone="good">In force</Tag>}
                <span className="min-w-0 flex-1 basis-60 text-hawk-text2">
                  {moment(version.time)} by {version.by},{' '}
                  {version.mode === 'enforce' ? 'blocks' : 'only observes'}
                  {version.signedBy ? `, signed by ${version.signedBy}` : ''}
                  {version.restores ? `, copy of version ${version.restores}` : ''}
                </span>
                {!active && (
                  <Button
                    aria-expanded={open?.number === version.number}
                    onClick={() => show(version.number)}
                  >
                    {open?.number === version.number ? 'Hide' : 'Compare'}
                  </Button>
                )}
              </div>
              {open?.number === version.number && (
                <>
                  <Changes lines={lines} first={false} />
                  {can('admin') && (
                    <div className="flex flex-wrap items-end gap-3">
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
                        disabled={data.needsCode && code === ''}
                        question={`Put version ${version.number} back in force?`}
                        onConfirm={() =>
                          void run(() => api.restorePolicy(version.number, code || undefined)).then(
                            (worked) => {
                              setCode('');
                              if (worked) setOpen(null);
                            },
                          )
                        }
                      >
                        Go back to version {version.number}
                      </ConfirmButton>
                    </div>
                  )}
                </>
              )}
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}
