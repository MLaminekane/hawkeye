import { useState } from 'react';
import type { Role } from '../../api';
import { Once, ProvenButton } from '../../components/Proven';
import {
  Choice,
  ConfirmButton,
  Empty,
  Failure,
  INPUT,
  Labelled,
  Loading,
  Panel,
} from '../../components/ui';
import { manage, type PeopleData } from '../../manage';
import { moment } from '../../protection';
import { useLoad, useProtection } from '../../state';

const ROLES: { value: Role; label: string }[] = [
  { value: 'viewer', label: 'Reads' },
  { value: 'operator', label: 'Answers and stops' },
  { value: 'admin', label: 'Changes the settings' },
];

export function People() {
  const { data, error, reload } = useLoad(manage.people);
  if (!data)
    return error ? (
      <Failure message={error} onRetry={() => void reload()} />
    ) : (
      <Panel title="People">
        <Loading />
      </Panel>
    );
  return (
    <>
      <Approvers names={data.approvers} onDone={reload} />
      <Access list={data.access} onDone={reload} />
    </>
  );
}

export function Approvers({ names, onDone }: { names: string[]; onDone: () => Promise<void> }) {
  const { can, me, run } = useProtection();
  const [name, setName] = useState(names.length === 0 ? me.name : '');
  const [first, setFirst] = useState('');
  const [again, setAgain] = useState('');
  const act = async (action: () => Promise<unknown>) => {
    const worked = await run(action);
    await onDone();
    return worked;
  };
  // The first one is a person who then has to answer: this page knows them by the name they signed in with.
  const locked = names.length === 0 && name.trim() !== me.name;
  const ready = name.trim() !== '' && first.length >= 6 && first === again && !locked;
  return (
    <Panel title="Who can say yes, with a code">
      {names.length === 0 && (
        <Empty title="Nobody is registered">
          Anyone signed in here as an operator can answer, and so can a program that clicks for
          them. A code is what an agent does not have.
        </Empty>
      )}
      <ul>
        {names.map((who) => (
          <li key={who} className="row flex flex-wrap items-center gap-3 px-5 py-3 text-sm">
            <span className="min-w-0 flex-1 basis-40 font-medium text-hawk-text">
              {who}
              {who === me.name && <span className="font-normal text-hawk-text2">, you</span>}
            </span>
            {can('admin') && (
              <ProvenButton
                look="danger"
                why={
                  names.length === 1
                    ? 'Nobody needs a code any more, and any program of this account can answer.'
                    : `${who} can no longer answer.`
                }
                onConfirm={(code) => act(() => manage.removeApprover(who, code))}
              >
                Remove
              </ProvenButton>
            )}
          </li>
        ))}
      </ul>
      {can('admin') && (
        <div className="space-y-3 border-t border-hawk-border-subtle px-5 py-4 text-sm">
          <div className="grid gap-3 sm:grid-cols-3">
            <Labelled label="Name of the person">
              <input
                className={INPUT}
                autoComplete="off"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </Labelled>
            <Labelled label="Their code, 6 characters or more">
              <input
                className={INPUT}
                type="password"
                autoComplete="new-password"
                value={first}
                onChange={(event) => setFirst(event.target.value)}
              />
            </Labelled>
            <Labelled label="The same code again">
              <input
                className={INPUT}
                type="password"
                autoComplete="new-password"
                value={again}
                onChange={(event) => setAgain(event.target.value)}
              />
            </Labelled>
          </div>
          {again !== '' && first !== again && <p className="text-hawk-red">The codes differ.</p>}
          {locked && (
            <p className="text-hawk-red">
              Register yourself first, as {me.name}: with another name, you could not answer here.
            </p>
          )}
          <ProvenButton
            look="primary"
            disabled={!ready}
            why={
              names.length === 0
                ? 'From now on, your code is needed to answer and to lower the protection. Nobody can read it again: keep it somewhere safe.'
                : `${name} will be able to answer for the agents of this machine.`
            }
            onConfirm={async (code) => {
              const worked = await act(() => manage.addApprover(name.trim(), first, code));
              if (worked) {
                setName('');
                setFirst('');
                setAgain('');
              }
              return worked;
            }}
          >
            Register this person
          </ProvenButton>
        </div>
      )}
    </Panel>
  );
}

function Access({ list, onDone }: { list: PeopleData['access']; onDone: () => Promise<void> }) {
  const { run } = useProtection();
  if (list === null)
    return (
      <Panel title="Who can open this dashboard">
        <Empty title="Only an admin sees this list" />
      </Panel>
    );
  return (
    <Panel title="Who can open this dashboard">
      <ul>
        {list.map((grant) => (
          <li key={grant.id} className="row flex flex-wrap items-center gap-3 px-5 py-2.5 text-sm">
            <span className="font-medium text-hawk-text">{grant.name}</span>
            <span className="min-w-0 flex-1 basis-52 text-hawk-text2">
              {grant.role},{' '}
              {grant.app ? 'Mac application' : grant.kind === 'token' ? 'program' : 'browser'},{' '}
              {grant.app
                ? 'until it quits'
                : grant.expires === null
                  ? 'without end'
                  : `until ${moment(new Date(grant.expires).toISOString())}`}
            </span>
            <ConfirmButton
              question="End this access?"
              onConfirm={() => void run(() => manage.endAccess(grant.id)).then(() => onDone())}
            >
              End it
            </ConfirmButton>
          </li>
        ))}
      </ul>
      <Newcomer onDone={onDone} />
    </Panel>
  );
}

function Newcomer({ onDone }: { onDone: () => Promise<void> }) {
  const { run } = useProtection();
  const [kind, setKind] = useState<'link' | 'token'>('link');
  const [name, setName] = useState('');
  const [role, setRole] = useState<Role>('viewer');
  const [made, setMade] = useState<{ kind: 'link' | 'token'; text: string } | null>(null);
  const native = window.location.protocol === 'hawkeye:';
  const local = ['localhost', '127.0.0.1'].includes(window.location.hostname);
  return (
    <div className="space-y-3 border-t border-hawk-border-subtle px-5 py-4 text-sm">
      {native && (
        <p>
          Links and tokens need a separate dashboard server. Add the link path to the address
          printed by hawkeye serve.
        </p>
      )}
      <div className="flex flex-wrap items-end gap-3">
        <Choice
          label="What to make"
          value={kind}
          options={[
            { value: 'link', label: 'Link for a person' },
            { value: 'token', label: 'Token for a script' },
          ]}
          onChange={setKind}
        />
        <Choice label="What they may do" value={role} options={ROLES} onChange={setRole} />
      </div>
      <div className="max-w-sm">
        <Labelled label={kind === 'link' ? 'Who it is for' : 'What uses it'}>
          <input
            className={INPUT}
            autoComplete="off"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Labelled>
      </div>
      <ProvenButton
        look="primary"
        disabled={name.trim() === ''}
        why={
          kind === 'link'
            ? `Whoever opens the link first is ${name}, with the role ${role}. It works once, within 10 minutes.`
            : `Whoever has the token acts as ${name}, with the role ${role}, for 90 days.`
        }
        onConfirm={async (code) => {
          const worked = await run(async () => {
            const text =
              kind === 'link'
                ? `${native ? '' : window.location.origin}/login?code=${(await manage.makeLink(name.trim(), role, code)).code}`
                : (await manage.makeToken(name.trim(), role, 90, code)).token;
            setMade({ kind, text });
          });
          await onDone();
          return worked;
        }}
      >
        {kind === 'link' ? 'Make the link' : 'Make the token'}
      </ProvenButton>
      {made && (
        <Once
          title={made.kind === 'link' ? 'Give this link to the person' : 'Shown once'}
          text={made.text}
          onClose={() => setMade(null)}
        >
          {made.kind === 'link' &&
            local &&
            'This address only works on this machine. For another one, open this dashboard by the address the person uses, behind HTTPS.'}
        </Once>
      )}
      <p className="text-hawk-text2">Sign-in with your company account (SSO) does not exist.</p>
    </div>
  );
}
