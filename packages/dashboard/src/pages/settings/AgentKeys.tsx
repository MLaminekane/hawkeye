import { useState } from 'react';
import { Once } from '../../components/Proven';
import {
  Button,
  Choice,
  ConfirmButton,
  Empty,
  Failure,
  Folder,
  INPUT,
  Labelled,
  Loading,
  Panel,
  Tag,
} from '../../components/ui';
import { manage, type KeysData } from '../../manage';
import { useLoad, useProtection } from '../../state';

const OTHER = 'other';

/** An agent gets a pass instead of the key. Hawkeye puts the real one in, for one host only. */
export function AgentKeys() {
  const { can } = useProtection();
  const { data, error, reload } = useLoad(manage.keys);
  return (
    <Panel title="API keys your agents use without seeing them">
      {error && <Failure message={error} onRetry={() => void reload()} />}
      {!data && !error && <Loading />}
      {data && (
        <>
          <KeyList data={data} onDone={reload} />
          {can('admin') && !data.problem && <AddKey providers={data.providers} onDone={reload} />}
        </>
      )}
    </Panel>
  );
}

export function KeyList({ data, onDone }: { data: KeysData; onDone: () => Promise<void> }) {
  const { can, run } = useProtection();
  if (data.problem) return <Empty title="The list was changed">{data.problem}</Empty>;
  return (
    <>
      {data.keys.length === 0 && (
        <Empty title="No key yet">
          The agent receives a pass that only works through this machine. The real key stays here,
          and only goes to the host you choose.
        </Empty>
      )}
      {data.keys.length > 0 && !data.open && (
        <p className="flex flex-wrap items-center gap-2 border-b border-hawk-border-subtle px-5 py-2.5 text-sm text-hawk-text">
          <Tag tone="warn">Closed</Tag> The passes work while the monitor runs. Start it in “Tools
          and monitor”.
        </p>
      )}
      <ul>
        {data.keys.map((key) => (
          <li key={key.name} className="row flex flex-wrap items-center gap-3 px-5 py-2.5 text-sm">
            <span className="font-medium text-hawk-text">{key.name}</span>
            <span className="min-w-0 flex-1 basis-60 text-hawk-text2">
              Only for {key.host}, in <Folder path={key.project} />, until {key.until.slice(0, 10)}
            </span>
            {can('admin') && (
              <ConfirmButton
                question="Its pass stops working at once. Forget it?"
                onConfirm={() => void run(() => manage.removeKey(key.name)).then(() => onDone())}
              >
                Forget
              </ConfirmButton>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

function AddKey({ providers, onDone }: { providers: string[]; onDone: () => Promise<void> }) {
  const { run } = useProtection();
  const [provider, setProvider] = useState(providers[0] ?? OTHER);
  const [name, setName] = useState('');
  const [host, setHost] = useState('');
  const [header, setHeader] = useState('authorization');
  const [prefix, setPrefix] = useState('Bearer ');
  const [value, setValue] = useState('');
  const [days, setDays] = useState(30);
  const [made, setMade] = useState<{ host: string; settings: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const other = provider === OTHER;
  const add = async () => {
    setBusy(true);
    const worked = await run(async () =>
      setMade(
        await manage.addKey({
          name: name.trim() || provider,
          value,
          days,
          ...(other ? { host: host.trim(), header, prefix } : { provider }),
        }),
      ),
    );
    // Not kept in the page either.
    setValue('');
    await onDone();
    setBusy(false);
    if (worked) setName('');
  };
  return (
    <form
      aria-label="Add a key"
      className="space-y-3 border-t border-hawk-border-subtle px-5 py-4 text-sm"
      onSubmit={(event) => {
        event.preventDefault();
        void add();
      }}
    >
      <div className="flex flex-wrap gap-3">
        <Choice
          label="Service"
          value={provider}
          options={[...providers, OTHER].map((p) => ({
            value: p,
            label: p === OTHER ? 'Another one' : p,
          }))}
          onChange={setProvider}
        />
        <Choice
          label="How long"
          value={days}
          options={[
            { value: 7, label: '7 days' },
            { value: 30, label: '30 days' },
            { value: 90, label: '90 days' },
          ]}
          onChange={setDays}
        />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Labelled label="Name" hint="Adding a key with the same name replaces it.">
          <input
            className={INPUT}
            placeholder={other ? 'my-service' : provider}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Labelled>
        <Labelled label="The key" hint="Stored encrypted on this machine. No page shows it again.">
          <input
            className={INPUT}
            type="password"
            autoComplete="off"
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />
        </Labelled>
        {other && (
          <>
            <Labelled label="The only host that receives it">
              <input
                className={`${INPUT} font-mono`}
                placeholder="api.example.com"
                value={host}
                onChange={(event) => setHost(event.target.value)}
              />
            </Labelled>
            <Labelled label="Header, and what comes before the key">
              <span className="flex gap-2">
                <input
                  aria-label="Header"
                  className={`${INPUT} font-mono`}
                  value={header}
                  onChange={(event) => setHeader(event.target.value)}
                />
                <input
                  aria-label="Before the key"
                  className={`${INPUT} font-mono`}
                  value={prefix}
                  onChange={(event) => setPrefix(event.target.value)}
                />
              </span>
            </Labelled>
          </>
        )}
      </div>
      <Button
        type="submit"
        look="primary"
        disabled={busy || value.trim() === '' || (other && (!host.trim() || !name.trim()))}
      >
        Store it and give a pass
      </Button>
      {made && (
        <Once
          title={`Put this in the settings of the project, in place of the key for ${made.host}`}
          text={made.settings}
          onClose={() => setMade(null)}
        >
          Shown once. It works on this machine only, while the monitor runs.
        </Once>
      )}
    </form>
  );
}
