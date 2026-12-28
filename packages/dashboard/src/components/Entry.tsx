import { Link } from 'react-router-dom';
import type { AuditEntry } from '../api';
import { ago, categoryName, outcome, toolName } from '../protection';
import { Tag } from './ui';

/** One line of the audit log. It opens on the clues behind the decision. */
export function Entry({ entry, showProject }: { entry: AuditEntry; showProject?: boolean }) {
  const { tone, label } = outcome(entry);
  return (
    <details className="group border-b border-hawk-border-subtle last:border-b-0">
      <summary className="grid cursor-pointer grid-cols-[1fr_auto] items-start gap-x-3 gap-y-1 sm:grid-cols-[6.5rem_minmax(0,1fr)_auto] px-4 py-2.5 hover:bg-hawk-surface2">
        <span>
          <Tag tone={tone}>{label}</Tag>
        </span>
        <span className="order-last col-span-2 min-w-0 sm:order-none sm:col-span-1">
          <span className="block truncate font-mono text-sm text-hawk-text">
            {entry.action || entry.reason || toolName(entry.tool)}
          </span>
          {entry.action && entry.reason && (
            <span className="block truncate text-sm text-hawk-text2">{entry.reason}</span>
          )}
        </span>
        <time
          dateTime={entry.time}
          title={new Date(entry.time).toLocaleString()}
          className="whitespace-nowrap text-xs leading-6 text-hawk-text3"
        >
          {ago(entry.time)}
        </time>
      </summary>
      <div className="space-y-3 bg-hawk-surface2/50 px-4 py-3 text-sm sm:pl-[8.25rem]">
        {entry.action && (
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono text-xs text-hawk-text">
            {entry.action}
          </pre>
        )}
        {entry.reason && <p className="text-hawk-text">{entry.reason}</p>}
        {entry.signals.length > 0 && (
          <table className="w-full text-left text-xs">
            <caption className="pb-1 text-left text-hawk-text2">
              Risk {entry.score?.toFixed(2)}. From 0.50 a person decides, from 0.85 it is blocked.
            </caption>
            <tbody>
              {entry.signals.map((signal) => (
                <tr key={signal.id} className="border-t border-hawk-border-subtle align-top">
                  <td className="py-1.5 pr-3 font-mono tabular-nums text-hawk-text">
                    {signal.score.toFixed(2)}
                  </td>
                  <td className="py-1.5 pr-3 text-hawk-text">
                    {signal.title}
                    <span className="block break-all font-mono text-hawk-text3">
                      {signal.evidence}
                    </span>
                  </td>
                  <td className="hidden py-1.5 pr-3 text-hawk-text2 sm:table-cell">
                    {categoryName(signal.category)}
                  </td>
                  <td className="hidden py-1.5 font-mono text-hawk-text3 sm:table-cell">
                    {signal.refs.join(' ')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-hawk-text3">
          <span>Entry {entry.seq}</span>
          <span>{new Date(entry.time).toLocaleString()}</span>
          <span>By {entry.actor}</span>
          {entry.tool && <span>{toolName(entry.tool)}</span>}
          {showProject && entry.project && <span className="font-mono">{entry.project}</span>}
          {entry.session && (
            <Link
              to={`/log?session=${encodeURIComponent(entry.session)}`}
              className="underline hover:text-hawk-text"
            >
              Same session
            </Link>
          )}
        </p>
      </div>
    </details>
  );
}
