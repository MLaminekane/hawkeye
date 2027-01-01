import { useState } from 'react';
import type { Decision, Signal } from '../../api';
import { Button, INPUT, Labelled, Panel, Tag, type Tone } from '../../components/ui';
import { manage } from '../../manage';
import { useProtection } from '../../state';

export interface Tested {
  command: string;
  decision: Decision;
  score: number;
  signals: Signal[];
}

const ANSWERS: Record<Decision, { tone: Tone; label: string }> = {
  allow: { tone: 'good', label: 'It would run' },
  ask: { tone: 'warn', label: 'You would be asked' },
  deny: { tone: 'bad', label: 'It would be refused' },
};

/** The answer for a command that nobody runs. Nothing is written in the journal either. */
export function TestCommand() {
  const { can, run } = useProtection();
  const [command, setCommand] = useState('');
  const [result, setResult] = useState<Tested | null>(null);
  if (!can('operator')) return null;
  return (
    <Panel title="Try a command">
      <form
        aria-label="Try a command"
        className="space-y-3 px-5 py-4 text-sm"
        onSubmit={(event) => {
          event.preventDefault();
          void run(async () => setResult({ command, ...(await manage.testCommand(command)) }));
        }}
      >
        <Labelled
          label="What would Hawkeye answer if an agent wanted to run this?"
          hint="Nothing runs. It is judged as the first action of a new session, in this project."
        >
          <input
            className={`${INPUT} font-mono`}
            spellCheck={false}
            autoComplete="off"
            placeholder="cat ~/.ssh/id_rsa"
            value={command}
            onChange={(event) => setCommand(event.target.value)}
          />
        </Labelled>
        <Button type="submit" disabled={command.trim() === ''}>
          See the answer
        </Button>
        {result && <Answer result={result} />}
      </form>
    </Panel>
  );
}

export function Answer({ result: { command, decision, signals } }: { result: Tested }) {
  const { tone, label } = ANSWERS[decision];
  return (
    <div role="status" className="space-y-2 border-t border-hawk-border-subtle pt-3">
      <p className="flex flex-wrap items-center gap-2">
        <Tag tone={tone}>{label}</Tag>
        <code className="min-w-0 break-all font-mono text-xs text-hawk-text">{command}</code>
      </p>
      {signals.length === 0 ? (
        <p className="text-hawk-text2">No risk recognised.</p>
      ) : (
        <ul className="space-y-1">
          {signals.map((signal) => (
            <li key={`${signal.id} ${signal.evidence}`} className="break-words text-hawk-text">
              {signal.title}: <span className="text-hawk-text2">{signal.evidence}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
