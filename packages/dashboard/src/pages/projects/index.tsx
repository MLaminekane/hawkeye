import { useEffect, useState } from 'react';
import { chooseProject } from '../../api';
import { Once, ProvenButton } from '../../components/Proven';
import {
  Button,
  Choice,
  Empty,
  Failure,
  Folder,
  Head,
  INPUT,
  Labelled,
  Loading,
  Panel,
  Tag,
} from '../../components/ui';
import { manage, type Hook, type ProjectsData, type Scope, type Target } from '../../manage';
import { useLoad, useProtection } from '../../state';
import { Automatic, Browse } from './Automatic';
import { Permissions, Trust, WorkSession } from './Allowed';
import { AGENTS, checked, place, SCOPES } from './words';

export function ProjectsPage() {
  const { can } = useProtection();
  const { data, error, reload } = useLoad(manage.projects, '', false);
  const allowed = useLoad(manage.allowed);
  const automatic = !!data?.coverage;
  useEffect(() => {
    if (!automatic) return;
    const timer = setInterval(() => {
      if (!document.hidden) void reload();
    }, 30000);
    return () => clearInterval(timer);
  }, [automatic, reload]);
  return (
    <>
      <Head title="Projects">
        Where agents work, and whether each of their actions is checked. The other pages show the
        project you open here.
      </Head>
      {error && <Failure message={error} onRetry={() => void reload()} />}
      {data && can('admin') && (
        <Automatic key={JSON.stringify(data.coverage)} data={data} onDone={reload} />
      )}
      <Panel title="On this machine">
        {data?.incomplete && (
          <p className="px-5 py-3 text-sm text-hawk-text2">
            Some folders could not be listed or the scan limit was reached. Agent checks still use
            your chosen scope.
          </p>
        )}
        {!data && !error && <Loading />}
        {data && <ProjectList data={data} onDone={reload} />}
        {can('admin') && <AddProject onDone={reload} />}
      </Panel>
      {allowed.error && <Failure message={allowed.error} onRetry={() => void allowed.reload()} />}
      {allowed.data && !data?.machine && (
        <>
          <Trust data={allowed.data} onDone={allowed.reload} />
          <WorkSession data={allowed.data} onDone={allowed.reload} />
          <Permissions data={allowed.data} onDone={allowed.reload} />
        </>
      )}
      {can('admin') && <ForOthers />}
    </>
  );
}

export function ProjectList({ data, onDone }: { data: ProjectsData; onDone: () => Promise<void> }) {
  const { can, run } = useProtection();
  const [open, setOpen] = useState<string | null>(null);
  if (data.projects.length === 0)
    return <Empty title="No project yet">Add the folder where your agent works.</Empty>;
  return (
    <ul>
      {data.projects.map(({ path, hooks, covered, discovered }) => (
        <li key={path} aria-label={`Project ${path}`} className="row space-y-3 px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-3">
            <div className="min-w-0 flex-1 basis-60">
              <p className="font-medium text-hawk-text">
                <Folder path={path} />
              </p>
              <p className="break-all font-mono text-xs text-hawk-text2">{path}</p>
            </div>
            {path === data.current ? (
              <span className="text-sm text-hawk-text2">On the screen</span>
            ) : (
              <Button
                onClick={async () => {
                  if (discovered && !(await run(() => manage.addProject(path)))) return;
                  chooseProject(path);
                }}
              >
                {discovered ? 'Prepare and open' : 'Open'}
              </Button>
            )}
            {can('admin') && !discovered && (
              <Button
                aria-expanded={open === path}
                onClick={() => setOpen(open === path ? null : path)}
              >
                {open === path ? 'Close' : 'Agents'}
              </Button>
            )}
          </div>
          <dl className="space-y-1 text-sm">
            {AGENTS.map(({ target, name }) => {
              const { tone, label, detail } = checked(
                target,
                hooks,
                data.everywhere.filter((h) => !h.automatic || covered),
              );
              return (
                <div key={target} className="flex flex-wrap gap-x-3">
                  <dt className="w-28 text-hawk-text">{name}</dt>
                  <dd className="flex min-w-0 flex-1 basis-60 flex-wrap items-center gap-x-3 text-hawk-text2">
                    <Tag tone={tone}>{label}</Tag> {detail}
                  </dd>
                </div>
              );
            })}
          </dl>
          {open === path && (
            <Connect
              automatic={!!data.coverage}
              project={path}
              hooks={[...hooks, ...data.everywhere.filter((h) => !h.automatic)]}
              onDone={onDone}
            />
          )}
        </li>
      ))}
    </ul>
  );
}

function Connect({
  automatic,
  project,
  hooks,
  onDone,
}: {
  automatic: boolean;
  project: string;
  hooks: Hook[];
  onDone: () => Promise<void>;
}) {
  const { run } = useProtection();
  const [target, setTarget] = useState<Target>('claude');
  const [wanted, setWanted] = useState<Scope>('local');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const scopes = SCOPES[target].filter((s) => !automatic || s.value !== 'user');
  const scope = scopes.find((s) => s.value === wanted) ?? scopes[0]!;
  const installed = hooks.filter((h) => h.guards || h.problem);
  const install = async () => {
    setBusy(true);
    const worked = await run(() => manage.installHooks({ target, scope: scope.value, project }));
    await onDone();
    setBusy(false);
    if (worked) setDone(target);
  };
  return (
    <div className="space-y-4 rounded-xl bg-hawk-text/4 px-4 py-4 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <Choice
          label="Agent"
          value={target}
          options={AGENTS.map((a) => ({ value: a.target, label: a.name }))}
          onChange={setTarget}
        />
        <Choice
          label="Where"
          value={scope.value}
          options={scopes.map(({ value, label }) => ({ value, label }))}
          onChange={setWanted}
        />
      </div>
      <p className="text-hawk-text2">{scope.why}</p>
      <Button look="primary" disabled={busy} onClick={() => void install()}>
        {busy ? 'Testing and writing' : 'Check this agent'}
      </Button>
      {done && (
        <p role="status" className="text-hawk-text">
          Written. Restart the agent: it reads its settings when it starts.
          {done === 'codex' && ' Codex also asks you to trust the hook: type /hooks in Codex.'}
        </p>
      )}
      {installed.length > 0 && (
        <ul className="space-y-3 border-t border-hawk-border-subtle pt-4">
          {installed.map((hook) => {
            const name = AGENTS.find((a) => a.target === hook.target)!.name;
            return (
              <li
                key={`${hook.target} ${hook.scope}`}
                className="flex flex-wrap items-center gap-3 text-hawk-text"
              >
                <span className="min-w-0 flex-1 basis-52">
                  {name}: {place(hook.target, hook.scope).toLowerCase()}
                </span>
                <ProvenButton
                  look="danger"
                  why={`The actions of ${name} are no longer checked there, and nothing tells you when one is dangerous.`}
                  onConfirm={async (code) => {
                    const worked = await run(() =>
                      manage.removeHooks(
                        { target: hook.target, scope: hook.scope ?? 'user', project },
                        code,
                      ),
                    );
                    await onDone();
                    return worked;
                  }}
                >
                  Stop checking
                </ProvenButton>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function AddProject({ onDone }: { onDone: () => Promise<void> }) {
  const { run } = useProtection();
  const [folder, setFolder] = useState('');
  const [found, setFound] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState<string | null>(null);
  useEffect(() => {
    if (!folder) return setFound([]);
    let late = false;
    const timer = setTimeout(() => {
      manage
        .folders(folder)
        .then((answer) => !late && setFound(answer.folders))
        // Only a help to type: the server checks the folder when it is added.
        .catch(() => {});
    }, 150);
    return () => {
      late = true;
      clearTimeout(timer);
    };
  }, [folder]);
  const add = async () => {
    setBusy(true);
    let path = '';
    const worked = await run(async () => {
      path = (await manage.addProject(folder)).path;
    });
    await onDone();
    setBusy(false);
    if (!worked) return;
    setAdded(path);
    setFolder('');
  };
  return (
    <form
      aria-label="Add a project"
      className="space-y-3 border-t border-hawk-border-subtle px-5 py-4"
      onSubmit={(event) => {
        event.preventDefault();
        void add();
      }}
    >
      <Labelled
        label="Add the folder of a project"
        hint="Its whole path. Hawkeye creates .hawkeye in it and adds it to .gitignore: nothing else changes."
      >
        <input
          className={`${INPUT} font-mono`}
          list="folders"
          spellCheck={false}
          autoComplete="off"
          placeholder="~/code/my-project"
          value={folder}
          onChange={(event) => setFolder(event.target.value)}
        />
      </Labelled>
      <Browse select={setFolder} />
      <datalist id="folders">
        {found.map((path) => (
          <option key={path} value={path} />
        ))}
      </datalist>
      <Button type="submit" look="primary" disabled={busy || folder.trim() === ''}>
        {busy ? 'Adding' : 'Add this project'}
      </Button>
      {added && (
        <p role="status" className="text-sm text-hawk-text">
          Added. Check the status of each agent above.
        </p>
      )}
    </form>
  );
}

/** For an administrator who sends settings to other machines. */
function ForOthers() {
  const { run } = useProtection();
  const [made, setMade] = useState<{ name: string; text: string } | null>(null);
  return (
    <Panel title="Hooks for other machines">
      <div className="space-y-3 px-5 py-4 text-sm text-hawk-text2">
        <p>
          The same hooks as a text, for the managed settings a company pushes to its machines. Each
          one needs Hawkeye installed.
        </p>
        <div className="flex flex-wrap gap-2">
          {AGENTS.map(({ target, name }) => (
            <Button
              key={target}
              onClick={() =>
                void run(async () => setMade({ name, text: (await manage.hookFile(target)).text }))
              }
            >
              For {name}
            </Button>
          ))}
        </div>
        {made && (
          <Once title={`Hooks for ${made.name}`} text={made.text} onClose={() => setMade(null)} />
        )}
      </div>
    </Panel>
  );
}
