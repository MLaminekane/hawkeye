import type { ReactNode } from 'react';
import type { RcaResult } from '../../api';
import { Button, Panel, Tag, type Tone } from '../../components/ui';

const OUTCOMES: Record<RcaResult['outcome'], { tone: Tone; label: string }> = {
  success: { tone: 'good', label: 'The session succeeded' },
  partial: { tone: 'warn', label: 'The session succeeded in part' },
  failure: { tone: 'bad', label: 'The session failed' },
  unknown: { tone: 'neutral', label: 'Outcome unknown' },
};

const PARTS: Record<string, string> = {
  root_cause: 'Cause',
  contributing: 'Contributed',
  effect: 'Effect',
};

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <h3 className="text-[0.8125rem] text-hawk-text2">{title}</h3>
      <div className="mt-1 text-sm leading-6 text-hawk-text">{children}</div>
    </div>
  );
}

/** What the rules of Hawkeye read in the recording. They can be wrong, so the confidence shows. */
export function RootCause({ result, onClose }: { result: RcaResult; onClose: () => void }) {
  const { tone, label } = OUTCOMES[result.outcome];
  const drift = result.driftAnalysis;
  return (
    <Panel title="Root cause" aside={<Button onClick={onClose}>Close</Button>}>
      <div className="space-y-5 p-5">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <Tag tone={tone}>{label}</Tag>
          <span className="text-[0.8125rem] text-hawk-text2">Confidence: {result.confidence}</span>
        </div>
        <Part title="Summary">{result.summary}</Part>
        {result.primaryError && (
          <Part title={`First error, action ${result.primaryError.sequence}`}>
            <span className="break-words">{result.primaryError.description}</span>
          </Part>
        )}
        {result.causalChain.length > 0 && (
          <Part title="What led to it">
            <ol className="space-y-2">
              {result.causalChain.map((step) => (
                <li key={step.sequence} className="flex flex-wrap gap-x-4 sm:flex-nowrap">
                  <span className="w-32 shrink-0 tabular-nums text-hawk-text2">
                    {step.sequence}. {PARTS[step.relevance] ?? 'Context'}
                  </span>
                  <span className="min-w-0 break-words">
                    {step.description}
                    {step.explanation && (
                      <span className="block text-hawk-text2">{step.explanation}</span>
                    )}
                  </span>
                </li>
              ))}
            </ol>
          </Part>
        )}
        {result.errorPatterns.length > 0 && (
          <Part title="Errors that came back">
            <ul>
              {result.errorPatterns.slice(0, 5).map((error) => (
                <li key={error.pattern} className="break-words">
                  {error.pattern}{' '}
                  <span className="tabular-nums text-hawk-text2">({error.count} times)</span>
                </li>
              ))}
            </ul>
          </Part>
        )}
        {drift && (
          <Part title="Drift">
            {`From ${drift.lowestScore} to ${drift.highestScore} out of 100, ${drift.trend}.`}
            {drift.inflectionPoint &&
              ` It changed at action ${drift.inflectionPoint.sequence}, from ${drift.inflectionPoint.scoreBefore} to ${drift.inflectionPoint.scoreAfter}.`}
          </Part>
        )}
        {result.suggestions.length > 0 && (
          <Part title="Suggestions">
            <ol className="list-inside list-decimal">
              {result.suggestions.map((text) => (
                <li key={text}>{text}</li>
              ))}
            </ol>
          </Part>
        )}
      </div>
    </Panel>
  );
}
