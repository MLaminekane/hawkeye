import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { DEFAULT_DRIFT_MODELS } from '@mklamine/hawkeye-core/models';
import { api, type McpData, type PolicyData, type SettingsData } from '../../api';
import {
  Button,
  Code,
  ConfirmButton,
  Empty,
  Failure,
  Loading,
  Panel,
  Tag,
} from '../../components/ui';
import { useProtection } from '../../state';
import {
  ACTIONS,
  ALERT_EVENTS,
  clean,
  fromLines,
  newRule,
  problems,
  RULE_TYPES,
  toLines,
  type Rule,
} from './rules';

const INPUT =
  'w-full rounded-lg border border-hawk-border bg-hawk-bg px-3 py-1.5 text-sm text-hawk-text placeholder:text-hawk-text3 focus-visible:outline-2 focus-visible:outline-hawk-orange disabled:opacity-60';

function Labelled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-xs text-hawk-text2">{label}</span>
      {children}
    </label>
  );
}

export function SettingsPage() {
  const { can, reload } = useProtection();
  const editable = can('admin');
  const [saved, setSaved] = useState<SettingsData | null>(null);
  const [draft, setDraft] = useState<SettingsData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const data = clean(await api.getSettings());
      setSaved(data);
      setDraft(data);
    } catch (cause) {
      setError((cause as Error).message);
    }
  }, []);
  useEffect(() => void load(), [load]);

  const changed = JSON.stringify(saved) !== JSON.stringify(draft);
  useEffect(() => {
    if (!changed) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [changed]);

  if (error && !draft) return <Failure message={error} onRetry={() => void load()} />;
  if (!draft)
    return (
      <Panel title="Settings">
        <Loading lines={5} />
      </Panel>
    );

  const update = (patch: Partial<SettingsData>) => {
    setDone(false);
    setDraft({ ...draft, ...patch });
  };
  const wrong = problems(draft);
  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await api.saveSettings(draft);
      await load();
      setDone(true);
      await reload();
    } catch (cause) {
      setError((cause as Error).message);
    }
    setSaving(false);
  };

  return (
    <>
      <p className="text-sm text-hawk-text2">
        Saved in <Code>.hawkeye/config.json</Code>, for this project. The built-in protections
        (secrets, destruction, exfiltration, injection) work without any rule. Rules for every
        project of this machine go in <Code>~/.hawkeye/policy.json</Code>.
      </p>
      {!editable && (
        <p className="text-sm text-hawk-text">
          Your role can read these settings, not change them.
        </p>
      )}
      <fieldset disabled={!editable || saving} className="min-w-0 space-y-4">
        <Rules rules={draft.guardrails} onChange={(guardrails) => update({ guardrails })} />
        <Alerts hooks={draft.webhooks ?? []} onChange={(webhooks) => update({ webhooks })} />
        <Drift drift={draft.drift} onChange={(drift) => update({ drift })} />
        <Keys keys={draft.apiKeys ?? {}} onChange={(apiKeys) => update({ apiKeys })} />
      </fieldset>
      <McpTools />
      <PolicyFile />

      {(changed || done || error) && (
        <div className="sticky bottom-4 z-30 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-hawk-border bg-hawk-surface2 px-4 py-3 shadow-lg">
          <div role="status" className="text-sm text-hawk-text">
            {error ? (
              <span className="text-hawk-red">Not saved. {error}</span>
            ) : wrong.length > 0 ? (
              wrong.map((text) => <p key={text}>{text}</p>)
            ) : changed ? (
              'Changes are not saved yet.'
            ) : (
              'Saved. It applies from the next action.'
            )}
          </div>
          {changed && (
            <div className="flex gap-2">
              <Button onClick={() => setDraft(saved)}>Undo</Button>
              <Button
                look="primary"
                disabled={saving || wrong.length > 0}
                onClick={() => void save()}
              >
                {saving ? 'Saving' : 'Save'}
              </Button>
            </div>
          )}
        </div>
      )}
    </>
  );
}

// ── Rules ──

function Rules({ rules, onChange }: { rules: Rule[]; onChange: (rules: Rule[]) => void }) {
  const set = (index: number, patch: Partial<Rule>) =>
    onChange(rules.map((rule, i) => (i === index ? { ...rule, ...patch } : rule)));
  return (
    <Panel
      title="Rules"
      aside={
        <select
          aria-label="Add a rule"
          value=""
          onChange={(e) => onChange([...rules, newRule(e.target.value, rules)])}
          className="rounded-lg border border-hawk-border bg-hawk-surface2 px-2 py-1.5 text-sm text-hawk-text"
        >
          <option value="" disabled>
            Add a rule
          </option>
          {Object.entries(RULE_TYPES).map(([type, { label }]) => (
            <option key={type} value={type}>
              {label}
            </option>
          ))}
        </select>
      }
    >
      {rules.length === 0 && (
        <Empty title="No rule of your own">The built-in protections still apply.</Empty>
      )}
      {rules.map((rule, index) => {
        const type = RULE_TYPES[rule.type]!;
        return (
          <details key={index} className="border-b border-hawk-border-subtle last:border-b-0">
            <summary className="flex cursor-pointer flex-wrap items-center gap-3 px-4 py-2.5 hover:bg-hawk-surface2">
              <span className="w-36 text-sm font-medium text-hawk-text">{type.label}</span>
              <span className="min-w-0 flex-1 truncate font-mono text-xs text-hawk-text2">
                {type.fields
                  .map(({ key, kind }) =>
                    kind === 'list'
                      ? toLines(rule.config[key]).replaceAll('\n', ', ')
                      : rule.config[key],
                  )
                  .filter(Boolean)
                  .join(' / ')}
              </span>
              <Tag tone={rule.enabled ? 'good' : 'neutral'}>
                {rule.enabled
                  ? type.decides
                    ? (ACTIONS.find((a) => a.value === rule.action)?.label ?? 'Block')
                    : 'Ask a person'
                  : 'Off'}
              </Tag>
            </summary>
            <div className="space-y-3 bg-hawk-surface2/50 px-4 py-3">
              <p className="text-sm text-hawk-text2">{type.help}</p>
              <div className="grid gap-3 sm:grid-cols-2">
                {type.fields.map(({ key, label, kind, hint }) => (
                  <Labelled key={key} label={kind === 'list' ? `${label}, one per line` : label}>
                    {kind === 'list' ? (
                      <Lines
                        value={rule.config[key]}
                        placeholder={hint}
                        onChange={(value) =>
                          set(index, { config: { ...rule.config, [key]: value } })
                        }
                      />
                    ) : (
                      <input
                        type="number"
                        min="0"
                        step="any"
                        className={INPUT}
                        value={(rule.config[key] as number | undefined) ?? ''}
                        onChange={(e) =>
                          set(index, {
                            config: {
                              ...rule.config,
                              [key]: e.target.value === '' ? undefined : Number(e.target.value),
                            },
                          })
                        }
                      />
                    )}
                  </Labelled>
                ))}
                <Labelled label="Name">
                  <input
                    className={INPUT}
                    value={rule.name}
                    onChange={(e) => set(index, { name: e.target.value })}
                  />
                </Labelled>
                {type.decides && (
                  <Labelled label="When it matches">
                    <select
                      className={INPUT}
                      value={rule.action}
                      onChange={(e) => set(index, { action: e.target.value })}
                    >
                      {ACTIONS.map((action) => (
                        <option key={action.value} value={action.value}>
                          {action.label}
                        </option>
                      ))}
                    </select>
                  </Labelled>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => set(index, { enabled: !rule.enabled })}>
                  {rule.enabled ? 'Turn off' : 'Turn on'}
                </Button>
                <ConfirmButton
                  question="Remove this rule?"
                  onConfirm={() => onChange(rules.filter((_, i) => i !== index))}
                >
                  Remove
                </ConfirmButton>
              </div>
            </div>
          </details>
        );
      })}
    </Panel>
  );
}

/** Keeps the text as typed, so that a new empty line does not disappear. */
function Lines({
  value,
  onChange,
  placeholder,
}: {
  value: unknown;
  onChange: (value: string[]) => void;
  placeholder?: string;
}) {
  const [text, setText] = useState(() => toLines(value));
  const outside = toLines(value);
  useEffect(() => {
    setText((current) => (fromLines(current).join('\n') === outside ? current : outside));
  }, [outside]);
  return (
    <textarea
      rows={4}
      spellCheck={false}
      placeholder={placeholder}
      className={`${INPUT} font-mono`}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        onChange(fromLines(e.target.value));
      }}
    />
  );
}

// ── Alerts ──

type Webhook = NonNullable<SettingsData['webhooks']>[number];

function Alerts({ hooks, onChange }: { hooks: Webhook[]; onChange: (hooks: Webhook[]) => void }) {
  const set = (index: number, patch: Partial<Webhook>) =>
    onChange(hooks.map((hook, i) => (i === index ? { ...hook, ...patch } : hook)));
  return (
    <Panel
      title="Alerts"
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

// ── Drift ──

type DriftSettings = SettingsData['drift'];

function Drift({
  drift,
  onChange,
}: {
  drift: DriftSettings;
  onChange: (drift: DriftSettings) => void;
}) {
  const [models, setModels] = useState<Record<string, string[]>>({});
  const [offline, setOffline] = useState<string[]>([]);
  useEffect(() => {
    void api
      .getProviders()
      .then(setModels)
      .catch(() => {});
    void api
      .getLocalProviders()
      .then((local) => {
        setOffline(Object.keys(local).filter((name) => !local[name]!.available));
        const found = Object.entries(local).filter(([, p]) => p.available && p.models.length > 0);
        setModels((known) => ({
          ...known,
          ...Object.fromEntries(found.map(([name, p]) => [name, p.models])),
        }));
      })
      .catch(() => {});
  }, []);
  const set = (patch: Partial<DriftSettings>) => onChange({ ...drift, ...patch });
  const number = (key: 'warningThreshold' | 'criticalThreshold' | 'checkEvery', label: string) => (
    <Labelled label={label}>
      <input
        type="number"
        min={key === 'checkEvery' ? 1 : 0}
        max={100}
        className={INPUT}
        value={drift[key]}
        onChange={(e) => set({ [key]: Number(e.target.value) })}
      />
    </Labelled>
  );
  return (
    <Panel
      title="Drift"
      aside={
        <Button onClick={() => set({ enabled: !drift.enabled })}>
          {drift.enabled ? 'Turn off' : 'Turn on'}
        </Button>
      }
    >
      <div className="space-y-3 px-4 py-3">
        <p className="text-sm text-hawk-text2">
          A score from 0 to 100: how close the actions stay to the objective. With the hooks it
          comes from local rules. The model below is used by <Code>hawkeye record</Code>,{' '}
          <Code>analyze</Code> and <Code>report --llm</Code>.
        </p>
        {drift.enabled && (
          <>
            <div className="grid gap-3 sm:grid-cols-3">
              {number('warningThreshold', 'Warning below')}
              {number('criticalThreshold', 'Critical below')}
              {number('checkEvery', 'Actions between two checks')}
              <Labelled label="Provider">
                <select
                  className={INPUT}
                  value={drift.provider}
                  onChange={(e) => {
                    const provider = e.target.value;
                    set({
                      provider,
                      model: DEFAULT_DRIFT_MODELS[provider] ?? models[provider]?.[0] ?? '',
                    });
                  }}
                >
                  {[...new Set([drift.provider, ...Object.keys(models)])].map((name) => (
                    <option key={name} value={name}>
                      {name}
                      {offline.includes(name) ? ' (not running)' : ''}
                    </option>
                  ))}
                </select>
              </Labelled>
              <Labelled label="Model">
                <input
                  className={INPUT}
                  list="drift-models"
                  value={drift.model}
                  onChange={(e) => set({ model: e.target.value })}
                />
                <datalist id="drift-models">
                  {(models[drift.provider] ?? []).map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
              </Labelled>
              {(drift.provider === 'ollama' || drift.provider === 'lmstudio') && (
                <Labelled label="Address">
                  <input
                    className={INPUT}
                    value={
                      (drift.provider === 'ollama' ? drift.ollamaUrl : drift.lmstudioUrl) ?? ''
                    }
                    onChange={(e) =>
                      set(
                        drift.provider === 'ollama'
                          ? { ollamaUrl: e.target.value }
                          : { lmstudioUrl: e.target.value },
                      )
                    }
                  />
                </Labelled>
              )}
            </div>
            <label className="flex items-center gap-2 text-sm text-hawk-text">
              <input
                type="checkbox"
                className="accent-[var(--hawk-orange)]"
                checked={drift.stopOnCritical ?? false}
                onChange={(e) => set({ stopOnCritical: e.target.checked })}
              />
              Stop the session when the score becomes critical
            </label>
          </>
        )}
      </div>
    </Panel>
  );
}

// ── Keys ──

const PROVIDERS = { anthropic: 'Anthropic', openai: 'OpenAI', deepseek: 'DeepSeek' };
const MORE_PROVIDERS = { mistral: 'Mistral', google: 'Google' };

function Keys({
  keys,
  onChange,
}: {
  keys: Record<string, string>;
  onChange: (keys: Record<string, string>) => void;
}) {
  return (
    <Panel title="API keys">
      <div className="space-y-3 px-4 py-3">
        <p className="text-sm text-hawk-text2">
          Only for the drift model. They are written in clear in the settings file: an environment
          variable is safer. This page never receives the full keys.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          {Object.entries({ ...PROVIDERS, ...MORE_PROVIDERS }).map(([id, label]) => (
            <Labelled key={id} label={label}>
              <input
                className={`${INPUT} font-mono`}
                autoComplete="off"
                spellCheck={false}
                placeholder="Not set"
                value={keys[id] ?? ''}
                onFocus={(e) => e.target.select()}
                onChange={(e) => onChange({ ...keys, [id]: e.target.value })}
              />
            </Labelled>
          ))}
        </div>
      </div>
    </Panel>
  );
}

// ── MCP ──

const KINDS = {
  proxied: { tone: 'good', label: 'Checked' },
  direct: { tone: 'warn', label: 'Calls only' },
  remote: { tone: 'warn', label: 'Calls only' },
} as const;

function McpTools() {
  const { can } = useProtection();
  const [data, setData] = useState<McpData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    setError(null);
    try {
      setData(await api.mcp());
    } catch (cause) {
      setError((cause as Error).message);
    }
  }, []);
  useEffect(() => void load(), [load]);
  const held = data?.tools.filter((tool) => tool.status !== 'ok') ?? [];
  const accept = async (server: string, tool: string) => {
    try {
      await api.acceptTool(server, tool);
      await load();
    } catch (cause) {
      setError((cause as Error).message);
    }
  };
  return (
    <Panel title="MCP servers">
      {error && <Empty title={error} />}
      {!data && !error && <Loading />}
      {data && data.servers.length === 0 && held.length === 0 && (
        <Empty title={data.problem ?? 'No server in .mcp.json'} />
      )}
      {data && (
        <ul>
          {data.servers.map(({ name, kind }) => (
            <li
              key={name}
              className="flex flex-wrap items-center gap-3 border-b border-hawk-border-subtle px-4 py-2.5 text-sm last:border-b-0"
            >
              <span className="font-mono text-hawk-text">{name}</span>
              <Tag tone={KINDS[kind].tone}>{KINDS[kind].label}</Tag>
              <span className="text-hawk-text2">
                {kind === 'proxied' ? (
                  'Definitions are pinned, calls and results are checked.'
                ) : kind === 'direct' ? (
                  <>
                    To pin its tools, start it with{' '}
                    <Code>hawkeye mcp-proxy --name {name} -- …</Code>
                  </>
                ) : (
                  'A remote server: its tool definitions are not pinned.'
                )}
              </span>
            </li>
          ))}
          {held.map(({ server, tool, detail }) => (
            <li
              key={`${server}/${tool}`}
              className="flex flex-wrap items-center gap-3 border-b border-hawk-border-subtle px-4 py-2.5 text-sm last:border-b-0"
            >
              <Tag tone="bad">Hidden</Tag>
              <span className="font-mono text-hawk-text">
                {server} / {tool}
              </span>
              <span className="min-w-0 flex-1 text-hawk-text2">{detail}</span>
              {can('admin') && (
                <ConfirmButton
                  question="Trust its current definition?"
                  onConfirm={() => void accept(server, tool)}
                >
                  Accept
                </ConfirmButton>
              )}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

// ── policies.yml ──

function PolicyFile() {
  const [policy, setPolicy] = useState<PolicyData | null>(null);
  useEffect(() => {
    void api
      .getPolicies()
      .then(setPolicy)
      .catch(() => {});
  }, []);
  if (!policy?.rules?.length) return null;
  return (
    <Panel title="Rules shared in the repository">
      <p className="px-4 pt-3 text-sm text-hawk-text2">
        From <Code>.hawkeye/policies.yml</Code>. Change them there, so that they are reviewed like
        code.
      </p>
      <ul className="px-4 py-2">
        {policy.rules.map((rule) => (
          <li key={rule.name} className="flex flex-wrap items-center gap-3 py-1.5 text-sm">
            <Tag tone={rule.enabled ? 'good' : 'neutral'}>{rule.enabled ? 'On' : 'Off'}</Tag>
            <span className="text-hawk-text">{rule.name}</span>
            <span className="text-hawk-text2">
              {rule.description ?? RULE_TYPES[rule.type]?.label ?? rule.type}
            </span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
