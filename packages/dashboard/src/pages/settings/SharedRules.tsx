import { useState } from 'react';
import { api } from '../../api';
import { ProvenButton } from '../../components/Proven';
import { Button, Code, Empty, INPUT, Panel, Tag } from '../../components/ui';
import { manage } from '../../manage';
import { useLoad, useProtection } from '../../state';
import { save } from '../journal/save';
import { RULE_TYPES } from './rules';

/** The rules a team reviews like code, in a file of the repository. */
export function SharedRules() {
  const { can, run } = useProtection();
  const { data, reload } = useLoad(async () => ({
    policy: await api.getPolicies(),
    file: await manage.sharedRules(),
  }));
  const [draft, setDraft] = useState<string | null>(null);
  if (!data) return null;
  const { policy, file } = data;
  const exists = file.exists;
  const write = async (action: () => Promise<unknown>) => {
    const worked = await run(action);
    await reload();
    if (worked) setDraft(null);
    return worked;
  };
  return (
    <Panel
      title="Rules shared in the repository"
      aside={
        <span className="flex flex-wrap gap-2">
          <Button onClick={() => save('policies.yml', file.text, 'text/yaml')}>
            Save as a file
          </Button>
          {can('admin') && draft === null && (
            <Button onClick={() => setDraft(file.text)}>{exists ? 'Change' : 'Write it'}</Button>
          )}
        </span>
      }
    >
      {exists ? (
        <p className="px-5 pt-3 text-sm text-hawk-text2">
          From <Code>.hawkeye/policies.yml</Code>. They can only make the protection stricter.
        </p>
      ) : (
        draft === null && (
          <Empty title="No shared file">
            The rules above are only for you. In a file of the repository, a team reviews them like
            code.
          </Empty>
        )
      )}
      {draft !== null && (
        <div className="space-y-3 px-5 py-4">
          <input
            type="file"
            accept=".yml,.yaml"
            aria-label="Take the rules from a file"
            className="text-sm text-hawk-text2"
            onChange={(event) =>
              void event.target.files?.[0]?.text().then((text) => setDraft(text))
            }
          />
          <textarea
            aria-label="Text of the shared rules"
            rows={14}
            spellCheck={false}
            className={`${INPUT} font-mono text-xs leading-5`}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          <div className="flex flex-wrap items-start gap-2">
            {exists ? (
              <ProvenButton
                look="primary"
                why="The file is checked, then replaced. A rule that you removed no longer applies."
                onConfirm={(code) => write(() => manage.replaceRules(draft, code))}
              >
                Replace the file
              </ProvenButton>
            ) : (
              <Button look="primary" onClick={() => void write(() => manage.createRules(draft))}>
                Write the file
              </Button>
            )}
            <Button onClick={() => setDraft(null)}>Cancel</Button>
          </div>
        </div>
      )}
      <ul className="px-5 py-2">
        {exists &&
          policy?.rules?.map((rule) => (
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
