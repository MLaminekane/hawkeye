import { useState } from 'react';
import { api, type SettingsData, type SystemData } from '../../api';
import {
  Button,
  Code,
  ConfirmButton,
  Empty,
  INPUT,
  Labelled,
  Panel,
  Tag,
} from '../../components/ui';
import { count, moment } from '../../protection';
import { useProtection } from '../../state';
import { ALERT_EVENTS } from './rules';
import { alertState } from './status';

type Webhook = NonNullable<SettingsData['webhooks']>[number];

export function Alerts({
  hooks,
  onChange,
}: {
  hooks: Webhook[];
  onChange: (hooks: Webhook[]) => void;
}) {
  const set = (index: number, patch: Partial<Webhook>) =>
    onChange(hooks.map((hook, i) => (i === index ? { ...hook, ...patch } : hook)));
  return (
    <Panel
      title="Addresses of this project"
      aside={
        <Button
          onClick={() =>
            onChange([
              ...hooks,
              { enabled: true, url: '', events: ['blocked', 'approval_needed', 'injection'] },
            ])
          }
        >
          Add an address
        </Button>
      }
    >
      {hooks.length === 0 && (
        <Empty title="Nobody is told when something is blocked">
          Slack, Discord and plain webhooks work here. E-mail and log platforms are set in{' '}
          <Code>~/.hawkeye/policy.json</Code>.
        </Empty>
      )}
      {hooks.map((hook, index) => (
        <div
          key={index}
          className="space-y-3 border-b border-hawk-border-subtle px-4 py-3 last:border-b-0"
        >
          <Labelled label="Address of the webhook">
            <input
              className={`${INPUT} font-mono`}
              value={hook.url}
              placeholder="https://hooks.slack.com/services/..."
              autoComplete="off"
              onFocus={(e) => e.target.select()}
              onChange={(e) => set(index, { url: e.target.value })}
            />
          </Labelled>
          <div className="grid gap-x-4 gap-y-1.5 sm:grid-cols-2">
            {Object.entries(ALERT_EVENTS).map(([name, label]) => (
              <label key={name} className="flex items-center gap-2 text-sm text-hawk-text">
                <input
                  type="checkbox"
                  className="accent-[var(--hawk-orange)]"
                  checked={hook.events.includes(name)}
                  onChange={(e) =>
                    set(index, {
                      events: e.target.checked
                        ? [...hook.events, name]
                        : hook.events.filter((event) => event !== name),
                    })
                  }
                />
                {label}
              </label>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={() => set(index, { enabled: !hook.enabled })}>
              {hook.enabled ? 'Turn off' : 'Turn on'}
            </Button>
            <ConfirmButton
              question="Remove this address?"
              onConfirm={() => onChange(hooks.filter((_, i) => i !== index))}
            >
              Remove
            </ConfirmButton>
            {!hook.enabled && <Tag tone="neutral">Off</Tag>}
          </div>
        </div>
      ))}
    </Panel>
  );
}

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
      title={`Addresses in use (${alerts.length})`}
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
        <Empty title="No alert leaves this machine">
          An address of the project counts once it is saved, and accepted with{' '}
          <Code>hawkeye policy trust</Code> when the project asks for it.
        </Empty>
      )}
      <ul>
        {alerts.map((alert, i) => {
          const { tone, label } = alertState(alert.tested);
          return (
            <li
              key={i}
              className="flex flex-wrap items-center gap-3 border-b border-hawk-border-subtle px-4 py-2.5 text-sm last:border-b-0"
            >
              <Tag tone={tone}>{label}</Tag>
              <span className="text-hawk-text">
                {alert.type}, {alert.to}
              </span>
              <span className="min-w-0 flex-1 basis-60 break-words text-hawk-text2">
                {alert.tested &&
                  `${moment(alert.tested.time)}${alert.tested.problem ? `: ${alert.tested.problem}` : ''}. `}
                {count(alert.events.length, 'kind')} of events
              </span>
            </li>
          );
        })}
      </ul>
      {outbox.waiting > 0 && (
        <p className="border-t border-hawk-border-subtle px-4 py-2 text-sm text-hawk-text">
          {count(outbox.waiting, 'message')} not sent yet, {outbox.failing} after an error. The
          monitor tries again.
        </p>
      )}
    </Panel>
  );
}
