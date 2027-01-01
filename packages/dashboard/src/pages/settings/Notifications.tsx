import { useState } from 'react';
import { api, type SystemData } from '../../api';
import { Button, Code, Empty, Panel, Tag } from '../../components/ui';
import { count, moment } from '../../protection';
import { useProtection } from '../../state';
import { alertState } from './status';

/** What really happened to each address. "Ready" is never written for one that nobody tried. */
export function AlertState({
  system,
  onDone,
}: {
  system: SystemData;
  onDone: () => Promise<void>;
}) {
  const { can, run } = useProtection();
  const [busy, setBusy] = useState(false);
  const { alerts, outbox } = system;
  const test = async () => {
    setBusy(true);
    await run(api.testAlerts);
    await onDone();
    setBusy(false);
  };
  return (
    <Panel
      title={`Where alerts go (${alerts.length})`}
      aside={
        can('admin') &&
        alerts.length > 0 && (
          <Button disabled={busy} onClick={() => void test()}>
            {busy ? 'Sending' : 'Send a test'}
          </Button>
        )
      }
    >
      {alerts.length === 0 && (
        <Empty title="No alert outside of these pages">
          On a Mac, the application shows notifications: install it in Settings, Tools and monitor.
          An e-mail is optional, and is set in <Code>~/.hawkeye/policy.json</Code>.
        </Empty>
      )}
      <ul>
        {alerts.map((alert, i) => {
          const { tone, label } = alertState(alert.tested);
          return (
            <li key={i} className="flex flex-wrap items-center gap-3 row px-5 py-2.5 text-sm">
              <Tag tone={tone}>{label}</Tag>
              <span className="text-hawk-text">
                {alert.type === 'mac' ? 'Notification on this Mac' : `${alert.type}, ${alert.to}`}
              </span>
              <span className="min-w-0 flex-1 basis-60 break-words text-hawk-text2">
                {alert.tested &&
                  `${moment(alert.tested.time)}${alert.tested.problem ? `: ${alert.tested.problem}` : ''}. `}
                {alert.type === 'mac'
                  ? 'For a request that waits, this machine, or a protection that goes away.'
                  : `${count(alert.events.length, 'kind')} of events`}
              </span>
            </li>
          );
        })}
      </ul>
      {outbox.waiting > 0 && (
        <p className="border-t border-hawk-border-subtle px-5 py-2 text-sm text-hawk-text">
          {count(outbox.waiting, 'message')} not sent yet, {outbox.failing} after an error. The
          monitor tries again.
        </p>
      )}
    </Panel>
  );
}
