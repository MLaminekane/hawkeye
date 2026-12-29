import { api, type SystemData } from '../../api';
import { Code, Command, Empty, Facts, Loading, Panel, Tag } from '../../components/ui';
import { ago, moment } from '../../protection';
import { useLoad } from '../../state';
import { bytes } from './status';

/** Who answers, and how. People are added in a terminal: an agent can reach this page's server. */
export function ApprovalSettings() {
  const { data, error } = useLoad(api.policy);
  const people = useLoad(api.approvals);
  if (!data || !people.data)
    return <Panel title="Who answers">{error ? <Empty title={error} /> : <Loading />}</Panel>;
  const { approvers, from } = people.data;
  const { waitSeconds, twoPeople, delaySeconds } = data.approvals;
  return (
    <Panel title="Who answers, and how">
      <div className="space-y-4 px-4 py-4">
        <Facts
          rows={[
            [
              'People',
              approvers.length > 0
                ? approvers.join(', ')
                : 'Nobody is registered: anyone at a terminal of this account, or signed in here as an operator',
            ],
            [
              'Where',
              from === 'team'
                ? 'Only on the team server'
                : 'This page, a terminal, Slack when it is set',
            ],
            ['Time to answer', `${waitSeconds} seconds, then the action is refused`],
            [
              'Two people',
              twoPeople.length > 0
                ? `Dangerous commands in ${twoPeople.join(', ')}${approvers.length < 2 ? '. Not active: two people must be registered first' : ''}`
                : 'Never needed',
            ],
            [
              'After a yes',
              delaySeconds > 0
                ? `${delaySeconds} seconds to change your mind`
                : 'It starts at once',
            ],
            ['Teams, phone', 'Do not exist yet. On a phone, this page works in the browser'],
          ]}
        />
        <div className="space-y-2 text-sm text-hawk-text2">
          <p>
            Give each person a code. An agent that opened this page could click; it does not have
            the code.
          </p>
          <Command>hawkeye approvers add &lt;name&gt;</Command>
          <p>
            Times, two people and Slack are part of the policy, so that they are versioned with it.
          </p>
        </div>
      </div>
    </Panel>
  );
}

export function Team({ system: { team, access } }: { system: SystemData }) {
  return (
    <>
      <Panel title="Team server">
        {!team && (
          <Empty title="This machine works alone">
            A team server keeps a copy of the journal somewhere an agent of this machine cannot
            rewrite it. To start one: <Code>hawkeye team serve</Code>. To follow one:{' '}
            <Code>hawkeye team join &lt;url&gt; &lt;code&gt;</Code>
          </Empty>
        )}
        {team?.role === 'member' && (
          <div className="px-4 py-4">
            <Facts
              rows={[
                ['Follows', `${team.name}, ${team.url}`],
                ['Last contact', team.at ? moment(team.at) : 'Never'],
                [
                  'State',
                  team.problem ? (
                    <span className="text-hawk-red">{team.problem}</span>
                  ) : (
                    <Tag tone="good">Works</Tag>
                  ),
                ],
              ]}
            />
          </div>
        )}
        {team?.role === 'server' && (
          <ul>
            {team.machines.map((machine) => (
              <li
                key={machine.name}
                className="flex flex-wrap items-center gap-3 border-b border-hawk-border-subtle px-4 py-2.5 text-sm last:border-b-0"
              >
                <span className="font-medium text-hawk-text">{machine.name}</span>
                <Tag tone={machine.broken ? 'bad' : machine.mode === 'enforce' ? 'good' : 'warn'}>
                  {machine.broken
                    ? 'Log changed'
                    : machine.mode === 'enforce'
                      ? 'Blocks'
                      : 'Only observes'}
                </Tag>
                <span className="text-hawk-text2">
                  Hawkeye {machine.version}, {ago(machine.seen)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <Panel title="Who can open this dashboard">
        {access === null && <Empty title="Only an admin sees this list" />}
        {access && (
          <ul>
            {access.map((grant) => (
              <li
                key={grant.id}
                className="flex flex-wrap items-center gap-3 border-b border-hawk-border-subtle px-4 py-2.5 text-sm last:border-b-0"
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
        <div className="space-y-2 border-t border-hawk-border-subtle px-4 py-3 text-sm text-hawk-text2">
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
      <div className="px-4 py-4">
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
              'Nothing by itself, except the alerts and the team server you chose, and a cloud model if you use one',
            ],
          ]}
        />
      </div>
    </Panel>
  );
}
