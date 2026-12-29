import { Link } from 'react-router-dom';
import { api } from '../../api';
import { Button, Code, ConfirmButton, Empty, Panel, Tag } from '../../components/ui';
import { ago, count, moment } from '../../protection';
import { useLoad, useProtection } from '../../state';
import { costText, scoreText, shortId } from './measures';

/** Sessions that act now, and the way to stop one. */
export function Working() {
  const { can, run } = useProtection();
  const { data } = useLoad(() => api.overview(1));
  if (!data) return null;
  const stopped = new Map(data.stops.map((s) => [s.target, s]));
  // A stopped session can be missing from the active ones.
  const others = data.stops.filter(
    (s) => s.target !== '*' && !data.sessions.some((session) => session.id === s.target),
  );
  const release = (target: string, reason: string) => (
    <span className="flex flex-wrap items-center gap-2 text-sm text-hawk-text">
      <Tag tone="bad">Stopped</Tag> {reason}
      {can('operator') && (
        <Button onClick={() => void run(() => api.resume(target))}>Let it continue</Button>
      )}
    </span>
  );
  return (
    <Panel title={`Working now in this project (${data.sessions.length})`}>
      {data.sessions.length === 0 && others.length === 0 && (
        <Empty title="No agent is working here">
          Sessions appear by themselves once the hooks are installed:{' '}
          <Code>hawkeye hooks install</Code>
        </Empty>
      )}
      <ul>
        {data.sessions.map((session) => (
          <li
            key={session.id}
            className="flex flex-wrap items-center gap-x-4 gap-y-2 row px-5 py-3"
          >
            <span className="min-w-0 flex-1 basis-64">
              <Link
                to={`/session/${session.hawkeyeId}`}
                className="line-clamp-2 text-sm font-medium text-hawk-text hover:underline"
              >
                {session.objective}
              </Link>
              <span className="block text-xs text-hawk-text2">
                {[
                  session.agent,
                  session.branch,
                  `started ${moment(session.startedAt)}`,
                  shortId(session.hawkeyeId),
                ]
                  .filter(Boolean)
                  .join(', ')}
              </span>
              <span className="block text-xs text-hawk-text2">
                Last action {ago(session.lastActivityAt)}.{' '}
                {session.actions !== null && `${count(session.actions, 'action')}. `}Cost,
                estimated: {costText(session.costUsd).toLowerCase()}. On track:{' '}
                {scoreText(session.drift).toLowerCase()}
              </span>
            </span>
            {stopped.has(session.id)
              ? release(session.id, stopped.get(session.id)!.reason)
              : can('operator') && (
                  <ConfirmButton
                    question="Refuse every action of this session?"
                    onConfirm={() => void run(() => api.stop(session.id))}
                  >
                    Stop
                  </ConfirmButton>
                )}
          </li>
        ))}
        {others.map((stop) => (
          <li key={stop.target} className="space-y-1.5 row px-5 py-3">
            <span className="break-all font-mono text-xs text-hawk-text2">{stop.target}</span>
            {release(stop.target, stop.reason)}
          </li>
        ))}
      </ul>
    </Panel>
  );
}
