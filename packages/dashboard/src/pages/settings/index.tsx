import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, type SettingsData, type SystemData } from '../../api';
import { Button, Choice, Code, Failure, Head, Loading, Panel } from '../../components/ui';
import { useLoad, useProtection } from '../../state';
import { AgentKeys } from './AgentKeys';
import { Health } from './Health';
import { McpTools } from './Mcp';
import { Drift, Keys } from './Model';
import { AlertState } from './Notifications';
import { Rules } from './RuleList';
import { clean, newRule, problems } from './rules';
import { People } from './People';
import { SharedRules } from './SharedRules';
import { PARTS, readPart, type Part } from './status';
import { ApprovalSettings, Data, Team } from './System';
import { Terminal } from './Terminal';
import { Tools } from './Tools';

/** Parts whose content is written in the settings file of the project. */
const SAVED: Part[] = ['protection', 'model'];

export function SettingsPage() {
  const { can, reload } = useProtection();
  const editable = can('admin');
  const [params, setParams] = useSearchParams();
  const part = readPart(params.get('part'));
  const command = params.get('command');
  const system = useLoad(api.system);
  const [saved, setSaved] = useState<SettingsData | null>(null);
  const [draft, setDraft] = useState<SettingsData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);
  const [made, setMade] = useState<string | null>(null);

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

  // "Make a rule from it", in the journal: the rule is written here, and saved by the person.
  useEffect(() => {
    if (!command || !draft || !editable) return;
    const rule = { ...newRule('command_block', draft.guardrails), config: { patterns: [command] } };
    setDraft({ ...draft, guardrails: [...draft.guardrails, rule] });
    setMade(rule.name);
    setParams({ part: 'protection' }, { replace: true });
  }, [command, draft, editable, setParams]);

  const changed = JSON.stringify(saved) !== JSON.stringify(draft);
  useEffect(() => {
    if (!changed) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [changed]);

  const update = (patch: Partial<SettingsData>) => {
    setDone(false);
    setDraft((current) => current && { ...current, ...patch });
  };
  const wrong = draft ? problems(draft) : [];
  const save = async () => {
    if (!draft) return;
    setSaving(true);
    setError(null);
    try {
      await api.saveSettings(draft);
      await load();
      setDone(true);
      setMade(null);
      await reload();
    } catch (cause) {
      setError((cause as Error).message);
    }
    setSaving(false);
  };

  return (
    <>
      <Head title="Settings">
        The built-in protections work without any setting. Here you add what only you know.
      </Head>
      <Choice
        label="Part of the settings"
        value={part}
        options={[...PARTS]}
        onChange={(value) => setParams({ part: value })}
      />
      {SAVED.includes(part) && (
        <p className="text-sm text-hawk-text2">
          {editable
            ? 'Saved for this project in '
            : 'Your role can read these settings, not change them. They are in '}
          <Code>.hawkeye/config.json</Code>. For every project of this machine:{' '}
          <Code>~/.hawkeye/policy.json</Code>
        </p>
      )}
      {SAVED.includes(part) &&
        (draft ? (
          <fieldset disabled={!editable || saving} className="min-w-0 space-y-4">
            {part === 'protection' && (
              <Rules
                rules={draft.guardrails}
                open={made}
                suggested={system.data?.suggestedRules}
                onChange={(guardrails) => update({ guardrails })}
              />
            )}
            {part === 'model' && (
              <>
                <Drift drift={draft.drift} onChange={(drift) => update({ drift })} />
                <Keys keys={draft.apiKeys ?? {}} onChange={(apiKeys) => update({ apiKeys })} />
              </>
            )}
          </fieldset>
        ) : error ? (
          <Failure message={error} onRetry={() => void load()} />
        ) : (
          <Panel title="Settings">
            <Loading lines={5} />
          </Panel>
        ))}
      {part === 'protection' && (
        <>
          <SharedRules />
          <McpTools />
        </>
      )}
      {part === 'approvals' && <ApprovalSettings />}
      {part === 'people' && <People />}
      {part === 'keys' && <AgentKeys />}
      {part === 'tools' && <Tools />}
      {part === 'terminal' && <Terminal />}
      {(part === 'notifications' || part === 'team' || part === 'data') && (
        <FromSystem part={part} {...system} />
      )}

      {draft && (changed || done || error) && (
        <div className="sticky bottom-4 z-30 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-hawk-border bg-hawk-surface2 px-5 py-3 shadow-lg">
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

function FromSystem({
  part,
  data,
  error,
  reload,
}: {
  part: 'notifications' | 'team' | 'data';
  data: SystemData | null;
  error: string | null;
  reload: () => Promise<void>;
}) {
  if (!data)
    return error ? (
      <Failure message={error} onRetry={() => void reload()} />
    ) : (
      <Panel title="State">
        <Loading />
      </Panel>
    );
  if (part === 'notifications') return <AlertState system={data} onDone={reload} />;
  if (part === 'team') return <Team system={data} onDone={reload} />;
  return (
    <>
      <Data system={data} />
      <Health />
    </>
  );
}
