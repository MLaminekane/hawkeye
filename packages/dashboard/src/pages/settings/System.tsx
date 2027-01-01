import { useState } from 'react';
import { api, type SystemData } from '../../api';
import { ProvenButton } from '../../components/Proven';
import { Empty, Facts, INPUT, Labelled, Loading, More, Panel, Tag } from '../../components/ui';
import { manage } from '../../manage';
import { ago, moment } from '../../protection';
import { useLoad, useProtection } from '../../state';
import { bytes } from './status';
import { Cluster, Invite, Join, Leave, RemoveMachine } from './TeamActions';

/** Who answers, and how. */
export function ApprovalSettings() {
  const { data, error } = useLoad(api.policy);
  const people = useLoad(api.approvals);
  if (!data || !people.data)
    return <Panel title="Who answers">{error ? <Empty title={error} /> : <Loading />}</Panel>;
  const { approvers, from } = people.data;
  const { waitSeconds, twoPeople, delaySeconds } = data.approvals;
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
            An agent that opened this page could click; it does not have the code of a person.{' '}
            <More to="/settings?part=people">Give each person a code</More>
          </p>
          <p>
            Times, two people and Slack are part of the policy, so that they are versioned with it.
          </p>
        </div>
      </div>
    </Panel>
  );
}

export function Team({
  system: { team, serves },
  onDone,
}: {
  system: SystemData;
  onDone: () => Promise<void>;
}) {
  const { can } = useProtection();
  return (
    <>
      <Panel title="Team server">
        {!team && (
          <Empty title="This machine works alone">
            A team server keeps a copy of the journal somewhere an agent of this machine cannot
            rewrite it, and answers for several machines.
          </Empty>
        )}
        {!team && !serves && can('admin') && <Join onDone={onDone} />}
        {team?.role === 'member' && (
          <div className="space-y-4 px-5 py-4">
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
            {can('admin') && <Leave name={team.name} onDone={onDone} />}
          </div>
        )}
        {team?.role === 'server' && (
          <ul>
            {team.machines.map((machine) => (
              <li
                key={machine.name}
                className="flex flex-wrap items-center gap-3 row px-5 py-2.5 text-sm"
              >
                <span className="font-medium text-hawk-text">{machine.name}</span>
                <Tag tone={machine.broken ? 'bad' : machine.mode === 'enforce' ? 'good' : 'warn'}>
                  {machine.broken
                    ? 'Log changed'
                    : machine.mode === 'enforce'
                      ? 'Blocks'
                      : 'Only observes'}
                </Tag>
                <span className="min-w-0 flex-1 basis-40 text-hawk-text2">
                  Hawkeye {machine.version}, {ago(machine.seen)}
                </span>
                {can('admin') && <RemoveMachine name={machine.name} onDone={onDone} />}
              </li>
            ))}
          </ul>
        )}
        {/* A server shows it is one as soon as a machine joined. The first is invited from here too. */}
        {team?.role !== 'member' && can('admin') && (team || serves) && <Invite onDone={onDone} />}
      </Panel>
      {can('admin') && <Cluster />}
    </>
  );
}

export function Data({ system }: { system: SystemData }) {
  const { can } = useProtection();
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
              'Nothing by itself, except the alerts and the team server you chose, and a cloud model if you use one',
            ],
          ]}
        />
      </div>
      {can('admin') && <Prune />}
    </Panel>
  );
}

function Prune() {
  const { run } = useProtection();
  const [days, setDays] = useState('90');
  const [removed, setRemoved] = useState<number | null>(null);
  return (
    <div className="space-y-3 border-t border-hawk-border-subtle px-5 py-4 text-sm">
      <div className="max-w-xs">
        <Labelled label="Remove the entries of the journal older than, in days">
          <input
            className={INPUT}
            type="number"
            min={1}
            value={days}
            onChange={(event) => setDays(event.target.value)}
          />
        </Labelled>
      </div>
      <ProvenButton
        look="danger"
        disabled={!(Number(days) >= 1)}
        why={`Everything decided more than ${days} days ago is deleted for good. The rest stays verifiable.`}
        onConfirm={(code) =>
          run(async () => setRemoved((await manage.prune(Number(days), code)).removed))
        }
      >
        Remove them
      </ProvenButton>
      {removed !== null && (
        <p role="status" className="text-hawk-text">
          {removed.toLocaleString()} entries removed.
        </p>
      )}
    </div>
  );
}
