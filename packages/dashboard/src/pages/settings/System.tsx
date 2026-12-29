import { api, type SystemData } from '../../api';
import { Command, Empty, Facts, Loading, Panel } from '../../components/ui';
import { moment } from '../../protection';
import { useLoad } from '../../state';
import { bytes } from './status';

/** Who answers, and how. People are added in a terminal: an agent can reach this page's server. */
export function ApprovalSettings() {
  const { data, error } = useLoad(api.approvals);
  if (!data)
    return <Panel title="Who answers">{error ? <Empty title={error} /> : <Loading />}</Panel>;
  const { approvers } = data;
  return (
    <Panel title="Who answers, and how">
      <div className="space-y-4 px-5 py-4">
        <Facts
          rows={[
            [
              'People',
              approvers.length > 0
                ? approvers.join(', ')
                : 'Nobody is registered: anyone at a terminal of this account, or signed in here as an operator',
            ],
            ['Where', 'The approvals page, or a terminal'],
            [
              'Time to answer',
              'One hour. The action is already refused meanwhile, and stays refused without an answer',
            ],
            [
              'After a yes',
              'The agent has 15 minutes to try again, unless you allowed it for longer',
            ],
          ]}
        />
        <div className="space-y-2 text-sm text-hawk-text2">
          <p>
            Give each person a code: a terminal then asks for it before a yes, and this dashboard
            only accepts one from the people registered here.
          </p>
          <Command>hawkeye approvers add &lt;name&gt;</Command>
        </div>
      </div>
    </Panel>
  );
}

export function Access({ system: { access } }: { system: SystemData }) {
  return (
    <>
      <Panel title="Who can open this dashboard">
        {access === null && <Empty title="Only an admin sees this list" />}
        {access && (
          <ul>
            {access.map((grant) => (
              <li
                key={grant.id}
                className="flex flex-wrap items-center gap-3 row px-5 py-2.5 text-sm"
              >
                <span className="font-medium text-hawk-text">{grant.name}</span>
                <span className="text-hawk-text2">
                  {grant.role}, {grant.kind === 'token' ? 'program' : 'browser'},{' '}
                  {grant.expires === null
                    ? 'without end'
                    : `until ${moment(new Date(grant.expires).toISOString())}`}
                </span>
              </li>
            ))}
          </ul>
        )}
        <div className="space-y-2 border-t border-hawk-border-subtle px-5 py-3 text-sm text-hawk-text2">
          <p>
            Sign-in with your company account (SSO) does not exist. People open a link made in a
            terminal, which works once:
          </p>
          <Command>hawkeye access link --name &lt;name&gt; --role viewer</Command>
        </div>
      </Panel>
    </>
  );
}

export function Data({ system }: { system: SystemData }) {
  return (
    <Panel title="What is kept, and where">
      <div className="px-5 py-4">
        <Facts
          rows={[
            ['Version', system.version],
            ...system.databases.map(({ path, size }): [string, React.ReactNode] => [
              path.endsWith('guard.db') ? 'Journal' : 'Sessions',
              <>
                <span className="break-all font-mono text-xs">{path}</span>, {bytes(size)}
              </>,
            ]),
            [
              'Kept',
              system.retentionDays === null
                ? 'Until you delete it'
                : `The journal: ${system.retentionDays} days, then removed by the monitor. Sessions: until you delete them`,
            ],
            ['Monitor', system.monitor ? 'Running' : 'Not running'],
            [
              'Outside watch',
              system.heartbeat
                ? 'A sign of life is sent: somebody is told when this machine goes silent'
                : 'None: nobody is told when this machine goes silent',
            ],
            [
              'What leaves',
              'Nothing by itself, except the alerts you chose, and a cloud model if you use one',
            ],
          ]}
        />
      </div>
    </Panel>
  );
}
