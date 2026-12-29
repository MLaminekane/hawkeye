import type { GuardrailsData } from '../../api';
import { Code, Panel, Tag } from '../../components/ui';

/** What works without any setting, and what a person added to it. */
export function Guardrails({ data }: { data: GuardrailsData }) {
  const none = data.ownRules + data.sharedRules === 0;
  return (
    <Panel title="What is checked on every action">
      {data.problem && <p className="px-5 pt-3 text-sm text-hawk-red">{data.problem}</p>}
      {data.untrusted.length > 0 && (
        <p className="px-5 pt-3 text-sm text-hawk-text">
          Settings of this project that would lower the protection are ignored:{' '}
          {data.untrusted.join(', ')}. To accept them: <Code>hawkeye policy trust</Code>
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
