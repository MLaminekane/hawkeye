import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, type GovernorData, type SetupStep } from '../../api';
import {
  Button,
  ButtonLink,
  Code,
  Command,
  Facts,
  Failure,
  Head,
  Loading,
  More,
  Panel,
  Tag,
} from '../../components/ui';
import { moment } from '../../protection';
import { useLoad, useProtection } from '../../state';
import { Editor } from './Editor';
import { decisionTable, ruleFrom, withRule, wording } from './text';
import { Signing } from './Signing';
import { TestCommand } from './TestCommand';
import { Versions } from './Versions';

export function PolicyPage() {
  const { can } = useProtection();
  const { data, error, reload } = useLoad(api.policy);
  const [params, setParams] = useSearchParams();
  const from = params.get('from');
  const [draft, setDraft] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  // A rule made from an event of the journal opens the editor, once.
  const current = data ? (data.active?.source ?? data.file?.source ?? data.template) : null;
  useEffect(() => {
    if (!from || current === null) return;
    setParams({}, { replace: true });
    void api
      .incident(from, 1)
      .then(({ found }) => {
        const rule = ruleFrom(found);
        if (rule) setDraft(withRule(current, rule));
        else setProblem(`Entry ${from} is not about an infrastructure command.`);
      })
      .catch((cause: Error) => setProblem(cause.message));
  }, [from, current, setParams]);

  return (
    <>
      <Head
        title="Policy"
        aside={
          data &&
          can('admin') &&
          draft === null && (
            <Button look="primary" onClick={() => setDraft(current)}>
              {data.active ? 'Change the policy' : 'Write a first policy'}
            </Button>
          )
        }
      >
        What agents may do. The guardrails work everywhere. The policy decides about infrastructure:
        kubectl, terraform, aws and the other governed tools.
      </Head>
      {(error ?? problem) && (
        <Failure
          message={(error ?? problem)!}
          onRetry={() => {
            setProblem(null);
            void reload();
          }}
        />
      )}
      {!data && !error && (
        <Panel title="Policy in force">
          <Loading lines={6} />
        </Panel>
      )}
      {data && (
        <>
          {draft !== null && (
            <Editor data={data} source={draft} onChange={setDraft} onClose={() => setDraft(null)} />
          )}
          {draft === null && <Setup steps={data.setup} />}
          <InForce data={data} />
          <Guardrails data={data} />
          <Versions data={data} />
          <TestCommand />
          {can('admin') && <Signing data={data} onDone={reload} />}
        </>
      )}
    </>
  );
}

/** Watch first, then decide. Shown until the policy blocks. */
export function Setup({ steps }: { steps: SetupStep[] }) {
  const done = steps.filter(({ state }) => state === 'done').length;
  if (done === steps.length) return null;
  return (
    <Panel
      title="Path to a policy that blocks"
      aside={
        <span className="text-sm tabular-nums text-hawk-text2">
          {done} of {steps.length} done
        </span>
      }
    >
      <ol>
        {steps.map(({ id, title, why, state, command, page }, i) => (
          <li
            key={id}
            aria-current={state === 'next' ? 'step' : undefined}
            className="row flex flex-wrap items-baseline gap-x-4 gap-y-2 px-5 py-3"
          >
            <span className="w-20 shrink-0">
              <Tag tone={state === 'done' ? 'good' : state === 'next' ? 'warn' : 'neutral'}>
                {state === 'done' ? 'Done' : state === 'next' ? 'Next' : 'Later'}
              </Tag>
            </span>
            <span className="min-w-0 flex-1 basis-72 text-sm">
              <span className="block font-medium text-hawk-text">
                {i + 1}. {title}
              </span>
              {state !== 'done' && <span className="block text-hawk-text2">{why}</span>}
            </span>
            {state === 'next' &&
              (command ? (
                <Command>{command}</Command>
              ) : (
                page &&
                page !== '/policy' && (
                  <ButtonLink to={page} look="plain">
                    Open
                  </ButtonLink>
                )
              ))}
          </li>
        ))}
      </ol>
    </Panel>
  );
}

export function InForce({ data }: { data: GovernorData }) {
  const { active, mode } = data;
  // A policy that no tool asks decides about nothing, whatever its mode.
  const enforced = mode === 'enforce' && data.shims.length > 0;
  const words = wording(enforced);
  const places = Object.keys(data.environments);
  return (
    <Panel
      title="In force for infrastructure"
      aside={
        <Tag tone={data.altered ? 'bad' : enforced ? 'good' : 'warn'}>
          {data.altered
            ? 'Changed behind our back'
            : mode === 'enforce'
              ? enforced
                ? 'Blocks'
                : 'Nothing to block'
              : 'Only observes'}
        </Tag>
      }
    >
      <div className="space-y-3 border-b border-hawk-border-subtle px-5 py-4">
        {data.altered && <p className="text-sm text-hawk-red">{data.altered}</p>}
        {mode === 'observe' && (
          <p className="text-sm leading-6 text-hawk-text">
            Nothing is held today: every governed command runs, and the journal says what would have
            been asked or refused. To block for real, change <Code>mode: observe</Code> into{' '}
            <Code>mode: enforce</Code>, look at the impact, then apply.
          </p>
        )}
        <Facts
          rows={[
            [
              'Version',
              active
                ? `${active.number}, applied ${moment(active.time)} by ${active.by}${active.restores ? `, copy of version ${active.restores}` : ''}`
                : 'None: the built-in policy applies, and it only observes',
            ],
            [
              'Signature',
              active
                ? active.signedBy
                  ? `Signed by ${active.signedBy}`
                  : 'Sealed on this machine. No other person signed it'
                : null,
            ],
            ['Hash', active && <span className="break-all font-mono text-xs">{active.hash}</span>],
            [
              'Governed tools',
              data.shims.length > 0 ? (
                data.shims.join(', ')
              ) : (
                <>
                  None: this policy decides about nothing yet.{' '}
                  <More to="/settings?part=tools">Put Hawkeye in front of them</More>
                </>
              ),
            ],
            [
              'hawkeye.yaml',
              data.file
                ? data.file.same
                  ? 'The file of this project is the version in force'
                  : 'The file of this project is different: it has no effect until a person applies it'
                : 'No file in this project',
            ],
            [
              'Two people',
              data.approvals.twoPeople.length > 0
                ? `For dangerous commands in ${data.approvals.twoPeople.join(', ')}, once two approvers are registered`
                : 'Never',
            ],
            [
              'Without answer',
              enforced
                ? `Refused after ${data.approvals.waitSeconds} seconds`
                : `Nothing waits today. Once enforced: refused after ${data.approvals.waitSeconds} seconds`,
            ],
          ]}
        />
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[36rem] text-left text-sm">
          <caption className="px-5 py-2 text-left text-xs text-hawk-text2">
            {enforced
              ? 'What happens when no rule matches'
              : 'Nothing is held today. What happens now, and what it would do once enforced on governed tools, when no rule matches'}
          </caption>
          <thead className="text-xs text-hawk-text2">
            <tr>
              <th scope="col" className="px-5 py-1.5 font-medium">
                Effect
              </th>
              {places.map((place) => (
                <th key={place} scope="col" className="px-5 py-1.5 font-medium">
                  {place}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {decisionTable(data).map(({ effect, decisions }) => (
              <tr key={effect} className="border-t border-hawk-border-subtle">
                <th scope="row" className="px-5 py-2 font-medium text-hawk-text">
                  {effect}
                </th>
                {decisions.map((decision, i) => (
                  <td key={places[i]} className="px-5 py-2">
                    <Tag tone={words[decision].tone}>{words[decision].label}</Tag>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h3 className="border-t border-hawk-border-subtle px-5 pb-1 pt-3 text-xs text-hawk-text2">
        Rules, the first one that matches wins
      </h3>
      {data.rules.length === 0 && (
        <p className="px-5 pb-3 text-sm text-hawk-text2">
          No rule: the table above decides about everything.
        </p>
      )}
      <ol>
        {data.rules.map((rule) => (
          <li
            key={rule.name}
            className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-hawk-border-subtle px-5 py-2 text-sm first:border-t-0"
          >
            <span className="font-medium text-hawk-text">{rule.name}</span>
            <Tag tone={words[rule.decision].tone}>{words[rule.decision].label}</Tag>
            <span className="min-w-0 break-words text-hawk-text2">
              {(['tools', 'effects', 'environments', 'agents', 'resources', 'verbs'] as const)
                .filter((key) => rule[key]?.length)
                .map((key) => `${key}: ${rule[key]!.join(', ')}`)
                .join(' · ')}
            </span>
          </li>
        ))}
      </ol>
    </Panel>
  );
}

export function Guardrails({ data }: { data: GovernorData }) {
  const none = data.ownRules + data.sharedRules === 0;
  return (
    <Panel
      title="Guardrails for every action"
      aside={
        <Link to="/settings?part=protection" className="link">
          Change the rules
        </Link>
      }
    >
      {data.problem && <p className="px-5 pt-3 text-sm text-hawk-red">{data.problem}</p>}
      {data.untrusted.length > 0 && (
        <p className="px-5 pt-3 text-sm text-hawk-text">
          Settings of this project that would lower the protection are ignored:{' '}
          {data.untrusted.join(', ')}. <More to="/projects">Read and accept them</More>
        </p>
      )}
      {none && (
        <p className="border-b border-hawk-border-subtle px-5 py-3 text-sm leading-6 text-hawk-text">
          <strong className="font-semibold">Nobody wrote a rule for this project.</strong> The
          built-in protections below still work. What they cannot know: which of your own files,
          commands and hosts matter, and how much an agent may spend.
        </p>
      )}
      <ul>
        {data.guardrails.map(({ id, label, state, builtIn, yours }) => (
          <li
            key={id}
            className="grid gap-x-4 gap-y-1 row px-5 py-3 text-sm sm:grid-cols-[5rem_10rem_minmax(0,1fr)]"
          >
            <span>
              <Tag tone={state === 'on' ? 'good' : 'neutral'}>{state === 'on' ? 'On' : 'Off'}</Tag>
            </span>
            <span className="font-medium text-hawk-text">{label}</span>
            <span className="text-hawk-text2">
              {builtIn} <span className="text-hawk-text">{yours}</span>
            </span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
