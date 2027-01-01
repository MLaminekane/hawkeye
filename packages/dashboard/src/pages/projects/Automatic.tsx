import { useState } from 'react';
import { ProvenButton } from '../../components/Proven';
import { Button, Choice, INPUT, Labelled, Panel, Tag } from '../../components/ui';
import { manage, type ProjectsData, type Coverage } from '../../manage';
import { useProtection } from '../../state';
import { AGENTS } from './words';

export function Browse({ select }: { select: (path: string) => void }) {
  const { run } = useProtection();
  if (typeof window === 'undefined' || window.location.protocol !== 'hawkeye:') return null;
  return (
    <Button
      onClick={() =>
        void run(async () => {
          const native = window as unknown as {
            webkit: {
              messageHandlers: {
                hawkeye: { postMessage: (value: object) => Promise<string | null> };
              };
            };
          };
          const path = await native.webkit.messageHandlers.hawkeye.postMessage({
            chooseFolder: true,
          });
          if (path) select(path);
        })
      }
    >
      Choose folder…
    </Button>
  );
}

export function Automatic({ data, onDone }: { data: ProjectsData; onDone: () => Promise<void> }) {
  const { run } = useProtection();
  const { coverage: current } = data;
  const [mode, setMode] = useState<Coverage['mode']>(current?.mode ?? 'account');
  const [root, setRoot] = useState(current?.root ?? '');
  const [excluded, setExcluded] = useState(current?.excluded.join('\n') ?? '');
  const choice = {
    mode,
    root: root.trim() || null,
    excluded: excluded
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean),
  };
  const active = data.everywhere.filter((h) => h.automatic && h.guards && !h.problem);
  return (
    <Panel title="Automatic protection">
      <div className="space-y-4 px-5 py-4 text-sm text-hawk-text">
        {current && (
          <>
            <p className="break-words">
              {current.mode === 'account' ? 'All projects in your account' : current.root} ·{' '}
              {current.excluded.length} excluded
            </p>
            <div className="flex flex-wrap gap-2">
              {AGENTS.map((a) => (
                <Tag
                  key={a.target}
                  tone={active.some((h) => h.target === a.target) ? 'good' : 'warn'}
                >
                  {a.name} ·{' '}
                  {active.some((h) => h.target === a.target) ? 'Installed' : 'Check setup'}
                </Tag>
              ))}
            </div>
            <p>Restart your agents after installation. In Codex, trust the hooks with /hooks.</p>
          </>
        )}
        <Choice
          label="Check Claude Code and Codex"
          value={mode}
          onChange={setMode}
          options={[
            { value: 'account', label: 'All projects in my account' },
            { value: 'folder', label: 'Inside one folder' },
          ]}
        />
        <p className="text-hawk-text2">
          New projects are checked from the first agent action. Each project keeps its own history
          and rules. This does not intercept every terminal command.
        </p>
        <Labelled
          label={
            mode === 'folder'
              ? 'Folder containing projects'
              : 'List existing projects under (optional)'
          }
          hint="For example, ~/Developer. Discovery reads folder names. Preparing a project creates .hawkeye and updates .gitignore."
        >
          <input
            className={INPUT}
            value={root}
            placeholder="~/Developer"
            onChange={(e) => setRoot(e.target.value)}
          />
        </Labelled>
        <Browse select={setRoot} />
        <Labelled
          label="Excluded folders"
          hint="One full path per line, including its subfolders. Local hooks and the machine monitor stay active."
        >
          <textarea
            className={INPUT}
            rows={2}
            value={excluded}
            placeholder="~/Developer/private"
            onChange={(e) => setExcluded(e.target.value)}
          />
        </Labelled>
        <Browse select={(path) => setExcluded((old) => [old, path].filter(Boolean).join('\n'))} />
        <div className="flex flex-wrap gap-3">
          <ProvenButton
            key={JSON.stringify(choice)}
            look="primary"
            disabled={mode === 'folder' && !choice.root}
            why={
              <>
                Replace Hawkeye’s account hooks for Claude Code and Codex. Check{' '}
                {mode === 'account' ? 'all projects in this account' : choice.root}.{' '}
                {choice.excluded.length > 0 && <>Skip {choice.excluded.join(', ')}.</>}
              </>
            }
            onConfirm={async (code) => {
              const ok = await run(() => manage.cover(choice, code));
              await onDone();
              return ok;
            }}
          >
            {current ? 'Save protection' : 'Enable protection'}
          </ProvenButton>
          {current && (
            <ProvenButton
              look="danger"
              why="Remove the automatic account hooks and stop discovery. Local hooks and recorded history remain."
              onConfirm={async (code) => {
                const ok = await run(() => manage.stopCoverage(code));
                await onDone();
                return ok;
              }}
            >
              Stop automatic checks
            </ProvenButton>
          )}
          <Button onClick={() => void onDone()}>Refresh projects</Button>
        </div>
      </div>
    </Panel>
  );
}
