import { useState } from 'react';
import { api, type HealthCheck } from '../../api';
import { Button, Code, Loading, Panel, Tag } from '../../components/ui';
import { count } from '../../protection';
import { useProtection } from '../../state';

const STATES = { ok: 'good', warning: 'warn', error: 'bad' } as const;

/** Same checks as `hawkeye doctor`. They read the whole journal, so only on demand. */
export function Health() {
  const { run } = useProtection();
  const [checks, setChecks] = useState<HealthCheck[] | null>(null);
  const [busy, setBusy] = useState(false);
  const check = async () => {
    setBusy(true);
    await run(async () => setChecks(await api.health()));
    setBusy(false);
  };
  return (
    <Panel
      title="Health"
      aside={
        <Button disabled={busy} onClick={() => void check()}>
          {checks ? 'Check again' : 'Check now'}
        </Button>
      }
    >
      {!checks &&
        (busy ? (
          <Loading />
        ) : (
          <p className="px-4 py-3 text-sm text-hawk-text2">
            Tests the hooks, the rules, the journal and the alerts, like <Code>hawkeye doctor</Code>
          </p>
        ))}
      {checks && (
        <ul className="px-4 py-2">
          {checks.map((item, i) => (
            <li key={i} className="flex flex-wrap gap-x-3 gap-y-1 py-1.5 text-sm">
              <span className="w-36 shrink-0">
                <Tag tone={STATES[item.state]}>{item.name}</Tag>
              </span>
              <span className="min-w-0 flex-1 basis-60 break-words text-hawk-text2">
                {item.detail}
              </span>
            </li>
          ))}
          <li className="py-1 text-xs text-hawk-text2">
            {count(checks.filter((c) => c.state !== 'ok').length, 'point')} to look at
          </li>
        </ul>
      )}
    </Panel>
  );
}
