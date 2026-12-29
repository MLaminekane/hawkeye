import { useEffect, useState } from 'react';
import { api, type PolicyData } from '../../api';
import {
  Button,
  Code,
  ConfirmButton,
  Empty,
  INPUT,
  Labelled,
  Panel,
  Tag,
} from '../../components/ui';
import { count } from '../../protection';
import { ACTIONS, fromLines, newRule, RULE_TYPES, toLines, type Rule } from './rules';

export function Rules({
  rules,
  onChange,
  open,
  suggested = [],
}: {
  rules: Rule[];
  onChange: (rules: Rule[]) => void;
  /** Name of a rule that was just made: shown open, so that a person reads it. */
  open?: string | null;
  /** Offered when there is none. They are never shown as active. */
  suggested?: Rule[];
}) {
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
        <Empty title="No rule of your own">
          <p>
            The built-in protections still apply. There is no budget: an agent can spend without
            end.
          </p>
          {suggested.length > 0 && (
            <p className="mt-3">
              <Button onClick={() => onChange(suggested)}>
                Start from {count(suggested.length, 'suggested rule')}
              </Button>
            </p>
          )}
        </Empty>
      )}
      {rules.map((rule, index) => {
        const type = RULE_TYPES[rule.type]!;
        return (
          <details
            key={index}
            open={rule.name === open || undefined}
            className="border-b border-hawk-border-subtle last:border-b-0"
          >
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

/** `.hawkeye/policies.yml`, reviewed with the code. */
export function PolicyFile() {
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
