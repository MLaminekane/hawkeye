import { useState } from 'react';
import { ProvenButton } from '../../components/Proven';
import {
  Button,
  Command,
  ConfirmButton,
  Empty,
  Failure,
  Loading,
  Panel,
  Tag,
} from '../../components/ui';
import { manage, type ToolsData } from '../../manage';
import { useLoad, useProtection } from '../../state';

export function Tools() {
  const { data, error, reload } = useLoad(manage.tools);
  if (!data)
    return error ? (
      <Failure message={error} onRetry={() => void reload()} />
    ) : (
      <Panel title="Monitor">
        <Loading />
      </Panel>
    );
  return (
    <>
      <MacApp app={data.app} onDone={reload} />
      <Monitor service={data.service} onDone={reload} />
      <Shims shims={data.shims} onDone={reload} />
    </>
  );
}

export function MacApp({ app, onDone }: { app: ToolsData['app']; onDone: () => Promise<void> }) {
  const { can, run } = useProtection();
  const [busy, setBusy] = useState(false);
  if (!app.supported) return null;
  const install = async () => {
    setBusy(true);
    await run(manage.installApp);
    await onDone();
    setBusy(false);
  };
  const current = app.installed && !app.outdated;
  return (
    <Panel title="Hawkeye as an application">
      <div className="space-y-3 px-5 py-4 text-sm text-hawk-text">
        <p className="flex flex-wrap items-center gap-2">
          <Tag tone={current ? 'good' : app.outdated ? 'warn' : 'neutral'}>
            {current ? 'Installed' : app.outdated ? 'To update' : 'Not installed'}
          </Tag>
          {current && 'Open it from Spotlight, or from the Applications folder of your account.'}
          {app.outdated && 'Hawkeye or Node changed since it was made.'}
        </p>
        <p className="text-hawk-text2">
          This dashboard in its own window, without a terminal. Its icon in the Dock shows how many
          requests wait, even with the window closed. The app remembers your project. Confirm
          changes with Touch ID or your Mac password. Quitting leaves installed hooks and the
          background monitor running.
        </p>
        {!app.compiler && (
          <>
            <p>It is made on this machine, with the tools of Apple. They are missing:</p>
            <Command>xcode-select --install</Command>
          </>
        )}
        {can('admin') && (
          <div className="flex flex-wrap items-start gap-2">
            {!current && app.compiler && (
              <Button look="primary" disabled={busy} onClick={() => void install()}>
                {busy ? 'Making it' : app.outdated ? 'Update it' : 'Put it in my applications'}
              </Button>
            )}
            {app.installed && (
              <ConfirmButton
                question="Remove the application? Nothing else changes."
                onConfirm={() => void run(manage.removeApp).then(() => onDone())}
              >
                Remove it
              </ConfirmButton>
            )}
          </div>
        )}
      </div>
    </Panel>
  );
}

export function Monitor({
  service,
  onDone,
}: {
  service: ToolsData['service'];
  onDone: () => Promise<void>;
}) {
  const { can, run } = useProtection();
  const [busy, setBusy] = useState(false);
  const install = async () => {
    setBusy(true);
    await run(manage.installService);
    // It says that it is alive a moment after it started.
    await new Promise((done) => setTimeout(done, 2000));
    await onDone();
    setBusy(false);
  };
  return (
    <Panel title="Monitor">
      <div className="space-y-3 px-5 py-4 text-sm text-hawk-text">
        <p className="flex flex-wrap items-center gap-2">
          <Tag tone={service.running ? 'good' : 'warn'}>
            {service.running ? 'Running' : 'Not running'}
          </Tag>
          {service.installed
            ? 'It starts at each login, restarts if it stops and runs while you are signed in and the machine is awake.'
            : service.running
              ? 'Only while the terminal that started it stays open.'
              : ''}
        </p>
        <p className="text-hawk-text2">
          It watches the programs of this machine, notices when a hook disappears, retries the
          alerts and opens the door of the API keys. The hooks protect without it. It needs no
          administrator right.
        </p>
        {!service.supported && (
          <>
            <p>On this system, start it with your own service manager:</p>
            <Command>hawkeye monitor</Command>
          </>
        )}
        {service.supported && can('admin') && (
          <div className="flex flex-wrap items-start gap-2">
            {(!service.installed || !service.running) && (
              <Button look="primary" disabled={busy} onClick={() => void install()}>
                {busy ? 'Starting' : 'Keep it running in the background'}
              </Button>
            )}
            {service.installed && (
              <ProvenButton
                look="danger"
                why="Nobody watches this machine any more, and the passes of the API keys stop working."
                onConfirm={async (code) => {
                  const worked = await run(() => manage.removeService(code));
                  await onDone();
                  return worked;
                }}
              >
                Stop it
              </ProvenButton>
            )}
          </div>
        )}
      </div>
    </Panel>
  );
}

export function Shims({
  shims,
  onDone,
}: {
  shims: ToolsData['shims'];
  onDone: () => Promise<void>;
}) {
  const { can, run } = useProtection();
  const installed = shims.filter((s) => s.installed).map((s) => s.tool);
  const [chosen, setChosen] = useState<string[]>(
    installed.length > 0 ? installed : shims.filter((s) => s.usual).map((s) => s.tool),
  );
  const added = chosen.filter((tool) => !installed.includes(tool));
  const act = async (action: () => Promise<unknown>) => {
    const worked = await run(action);
    await onDone();
    return worked;
  };
  return (
    <Panel title="Infrastructure tools behind Hawkeye">
      {installed.length === 0 && (
        <Empty title="None yet">
          An agent that calls one of these tools then meets Hawkeye first. It starts by observing:
          nothing is blocked until your policy says so. Your own terminal does not change.
        </Empty>
      )}
      <div className="space-y-4 px-5 py-4 text-sm">
        <fieldset disabled={!can('admin')} className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
          <legend className="sr-only">Tools</legend>
          {shims.map(({ tool, installed: on, found }) => (
            <label key={tool} className="flex items-center gap-2.5 text-hawk-text">
              <input
                type="checkbox"
                checked={chosen.includes(tool)}
                disabled={on}
                onChange={(event) =>
                  setChosen(
                    event.target.checked ? [...chosen, tool] : chosen.filter((t) => t !== tool),
                  )
                }
              />
              <span className="font-mono">{tool}</span>
              <span className="text-hawk-text2">
                {on ? 'Behind Hawkeye' : ''}
                {on && !found ? ', ' : ''}
                {found ? '' : 'not on this machine'}
              </span>
            </label>
          ))}
        </fieldset>
        {can('admin') && (
          <div className="flex flex-wrap items-start gap-2">
            <Button
              look="primary"
              disabled={added.length === 0}
              onClick={() => void act(() => manage.installShims(added))}
            >
              Put Hawkeye in front
            </Button>
            {installed.length > 0 && (
              <ProvenButton
                look="danger"
                why={`Agents call ${installed.join(', ')} directly again, without preview or approval.`}
                onConfirm={(code) => act(() => manage.removeShims(code))}
              >
                Step aside from all
              </ProvenButton>
            )}
          </div>
        )}
        <p className="text-hawk-text2">
          It works for agents with the hooks, and for those started with{' '}
          <code className="font-mono text-xs">hawkeye run</code>.
        </p>
      </div>
    </Panel>
  );
}
