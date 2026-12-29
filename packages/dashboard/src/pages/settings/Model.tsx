import { useEffect, useState } from 'react';
import { DRIFT_CHECK, DRIFT_LEVELS } from '@mklamine/hawkeye-core/drift-levels';
import { DEFAULT_DRIFT_MODELS } from '@mklamine/hawkeye-core/models';
import { api, type SettingsData } from '../../api';
import { Button, Code, Command, INPUT, Labelled, Panel, Tag } from '../../components/ui';
import { localState } from './status';

type DriftSettings = SettingsData['drift'];
type LocalProvider = Awaited<ReturnType<typeof api.getLocalProviders>>[string];

/** A model that is not running is a choice, not a breakdown: nothing protects less without it. */
export function LocalModel({
  provider,
  model,
  found,
}: {
  provider: string;
  model: string;
  found: LocalProvider | undefined;
}) {
  if (provider !== 'ollama' && provider !== 'lmstudio') return null;
  const { tone, label, why, command } = localState(provider, model, found);
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-hawk-border-subtle px-3 py-2 text-sm text-hawk-text">
      <Tag tone={tone}>{label}</Tag>
      <span className="min-w-0 flex-1 basis-60">{why}</span>
      {command && <Command>{command}</Command>}
    </div>
  );
}

export function Drift({
  drift,
  onChange,
}: {
  drift: DriftSettings;
  onChange: (drift: DriftSettings) => void;
}) {
  const [models, setModels] = useState<Record<string, string[]>>({});
  const [local, setLocal] = useState<Record<string, LocalProvider> | null>(null);
  useEffect(() => {
    void api
      .getProviders()
      .then(setModels)
      .catch(() => {});
    void api
      .getLocalProviders()
      .then((answer) => {
        setLocal(answer);
        const found = Object.entries(answer).filter(([, p]) => p.available && p.models.length > 0);
        setModels((known) => ({
          ...known,
          ...Object.fromEntries(found.map(([name, p]) => [name, p.models])),
        }));
      })
      .catch(() => {});
  }, []);
  const set = (patch: Partial<DriftSettings>) => onChange({ ...drift, ...patch });
  return (
    <Panel
      title="Drift, and the model that explains"
      aside={
        <Button onClick={() => set({ enabled: !drift.enabled })}>
          {drift.enabled ? 'Turn off' : 'Turn on'}
        </Button>
      }
    >
      <div className="space-y-3 px-5 py-3">
        <p className="text-sm text-hawk-text2">
          A score from 0 to 100: how close the actions stay to the objective. Under{' '}
          {DRIFT_LEVELS.warning} a session needs attention, under {DRIFT_LEVELS.critical} it is
          critical. These levels are the same everywhere and cannot be changed.
        </p>
        <p className="text-sm text-hawk-text2">
          With the hooks, local rules score the latest {DRIFT_CHECK.events} events every{' '}
          {DRIFT_CHECK.every} actions, without a model and also when this is turned off. The choices
          below are for <Code>hawkeye record</Code>, <Code>analyze</Code> and{' '}
          <Code>report --llm</Code>.
        </p>
        {drift.enabled && (
          <>
            <LocalModel
              provider={drift.provider}
              model={drift.model}
              found={local?.[drift.provider]}
            />
            <div className="grid gap-3 sm:grid-cols-3">
              <Labelled label="Actions between two checks">
                <input
                  type="number"
                  min={1}
                  max={100}
                  className={INPUT}
                  value={drift.checkEvery}
                  onChange={(e) => set({ checkEvery: Number(e.target.value) })}
                />
              </Labelled>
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
                      {local?.[name]?.available === false ? ' (not running)' : ''}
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
          </>
        )}
        <label className="flex items-center gap-2 text-sm text-hawk-text">
          <input
            type="checkbox"
            className="accent-[var(--hawk-orange)]"
            checked={drift.stopOnCritical ?? false}
            onChange={(e) => set({ stopOnCritical: e.target.checked })}
          />
          With the hooks, stop the session when a check is critical
        </label>
      </div>
    </Panel>
  );
}

const PROVIDERS = { anthropic: 'Anthropic', openai: 'OpenAI', deepseek: 'DeepSeek' };
const MORE_PROVIDERS = { mistral: 'Mistral', google: 'Google' };

export function Keys({
  keys,
  onChange,
}: {
  keys: Record<string, string>;
  onChange: (keys: Record<string, string>) => void;
}) {
  return (
    <Panel title="API keys">
      <div className="space-y-3 px-5 py-3">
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
