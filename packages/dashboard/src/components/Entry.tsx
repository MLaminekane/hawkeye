import { Link } from 'react-router-dom';
import { api, type AuditEntry } from '../api';
import { ago, blast, categoryName, outcome, plain, rule, toolName } from '../protection';
import { useProtection } from '../state';
import { Icon, Sign } from './icons';
import { ConfirmButton, Facts, Folder } from './ui';

const said = (entry: AuditEntry, name: string): string => {
  const value = entry.detail?.[name];
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
};

/** One line of the journal. It opens on what was asked, what decided, and the proof. */
export function Entry({ entry, open }: { entry: AuditEntry; open?: boolean }) {
  const { tone, label } = outcome(entry);
  const would = blast(entry.detail);
  return (
    <details open={open} className="row" id={`entry-${entry.seq}`}>
      <summary className="flex cursor-pointer items-start gap-3 px-5 py-3 transition-colors hover:bg-hawk-surface2/60 focus-visible:-outline-offset-3">
        <Sign tone={tone} className="mt-0.5 h-[1.125rem] w-[1.125rem]" />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-mono text-[0.8125rem] leading-5 text-hawk-text">
            {entry.action || entry.reason || toolName(entry.tool)}
          </span>
          <span className="block truncate text-[0.8125rem] leading-5 text-hawk-text2">
            <span className="font-medium text-hawk-text">{label}</span>{' '}
            {plain((entry.action && entry.reason) || rule(entry) || `By ${entry.actor}`)}
          </span>
        </span>
        <span className="whitespace-nowrap text-right text-xs leading-5 text-hawk-text3">
          <time dateTime={entry.time} title={new Date(entry.time).toLocaleString()}>
            {ago(entry.time)}
          </time>{' '}
          <span className="block tabular-nums">#{entry.seq}</span>
        </span>
        <Icon name="chevron" className="chevron mt-0.5 h-4 w-4 text-hawk-text3" />
      </summary>
      <div className="space-y-4 px-5 pb-5 pl-[3.125rem] text-sm">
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
            ['Decision', plain(entry.reason)],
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
            ['Project', entry.project && <Folder path={entry.project} />],
          ]}
        />
        {said(entry, 'preview') && (
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-hawk-surface2 px-4 py-3 font-mono text-xs leading-5 text-hawk-text">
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
  const link = 'link';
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
