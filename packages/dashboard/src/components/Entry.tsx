import { Link } from 'react-router-dom';
import { api, type AuditEntry } from '../api';
import { ago, blast, categoryName, outcome, rule, toolName } from '../protection';
import { useProtection } from '../state';
import { ConfirmButton, Facts, Tag } from './ui';

const said = (entry: AuditEntry, name: string): string => {
  const value = entry.detail?.[name];
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
};

/** One line of the journal. It opens on what was asked, what decided, and the proof. */
export function Entry({ entry, open }: { entry: AuditEntry; open?: boolean }) {
  const { tone, label } = outcome(entry);
  const would = blast(entry.detail);
  return (
    <details
      open={open}
      className="group border-b border-hawk-border-subtle last:border-b-0"
      id={`entry-${entry.seq}`}
    >
      <summary className="grid cursor-pointer grid-cols-[1fr_auto] items-start gap-x-3 gap-y-1 px-4 py-2.5 hover:bg-hawk-surface2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-hawk-orange sm:grid-cols-[8.5rem_minmax(0,1fr)_auto]">
        <span>
          <Tag tone={tone}>{label}</Tag>
        </span>
        <span className="order-last col-span-2 min-w-0 sm:order-none sm:col-span-1">
          <span className="block truncate font-mono text-sm text-hawk-text">
            {entry.action || entry.reason || toolName(entry.tool)}
          </span>
          <span className="block truncate text-sm text-hawk-text2">
            {(entry.action && entry.reason) || rule(entry) || `By ${entry.actor}`}
          </span>
        </span>
        <span className="whitespace-nowrap text-right text-xs leading-6 text-hawk-text3">
          <time dateTime={entry.time} title={new Date(entry.time).toLocaleString()}>
            {ago(entry.time)}
          </time>{' '}
          <span className="tabular-nums">#{entry.seq}</span>
        </span>
      </summary>
      <div className="space-y-3 bg-hawk-surface2/50 px-4 py-3 text-sm">
        {entry.action && (
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono text-sm text-hawk-text">
            {entry.action}
          </pre>
        )}
        <Facts
          rows={[
            ['It said', said(entry, 'intent')],
            ['Effect', would?.line],
            ['Where', would?.place],
            ['Decision', entry.reason],
            ['Rule', rule(entry)],
            ['Policy', said(entry, 'policy') && `version ${said(entry, 'policy')}`],
            [
              'Mandate',
              said(entry, 'passport') &&
                `${said(entry, 'mandate')} (passport ${said(entry, 'passport')}, ${said(entry, 'owner')} answers for it)`,
            ],
            ['Exit code', said(entry, 'exit')],
            ['By', entry.actor],
            ['Agent', entry.agent && entry.agent !== entry.actor ? entry.agent : ''],
            ['Tool', toolName(entry.tool)],
            [
              'Project',
              entry.project && <span className="break-all font-mono text-xs">{entry.project}</span>,
            ],
          ]}
        />
        {said(entry, 'preview') && (
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-hawk-surface px-3 py-2 font-mono text-xs leading-5 text-hawk-text">
            {said(entry, 'preview')}
          </pre>
        )}
        {entry.signals.length > 0 && <Signals entry={entry} />}
        <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-hawk-text3">
          <span>
            Entry {entry.seq}, {new Date(entry.time).toLocaleString()}
          </span>
          <span className="break-all font-mono">chained hash {entry.hash.slice(0, 24)}…</span>
        </p>
        <Actions entry={entry} />
      </div>
    </details>
  );
}

function Signals({ entry }: { entry: AuditEntry }) {
  return (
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
              <span className="block break-all font-mono text-hawk-text3">{signal.evidence}</span>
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
  );
}

/** What a person can do from here. Everything goes through the same checks as elsewhere. */
function Actions({ entry }: { entry: AuditEntry }) {
  const { can, run } = useProtection();
  const passport = said(entry, 'passport');
  const link = 'text-sm text-hawk-text underline hover:no-underline';
  const agentSession = entry.kind === 'decision' && entry.session;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <Link className={link} to={`/journal?event=${entry.seq}`}>
        Rebuild the incident
      </Link>
      {entry.session && (
        <Link className={link} to={`/activity?session=${encodeURIComponent(entry.session)}`}>
          Same session
        </Link>
      )}
      {entry.kind === 'decision' && entry.action && can('admin') && (
        <Link
          className={link}
          to={
            blast(entry.detail)
              ? `/policy?from=${entry.seq}`
              : `/settings?part=protection&command=${encodeURIComponent(entry.action.slice(0, 200))}`
          }
        >
          Make a rule from it
        </Link>
      )}
      {agentSession && can('operator') && (
        <ConfirmButton
          question="Refuse every action of this session?"
          onConfirm={() => void run(() => api.stop(entry.session!))}
        >
          Stop this session
        </ConfirmButton>
      )}
      {passport && can('operator') && (
        <ConfirmButton
          question="End this passport, and those that come from it?"
          onConfirm={() => void run(() => api.revokePassport(passport))}
        >
          Revoke its passport
        </ConfirmButton>
      )}
    </div>
  );
}
