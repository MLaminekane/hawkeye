/** Joining a team, adding machines to it, and a Kubernetes cluster. */

import { useState } from 'react';
import { Once, ProvenButton } from '../../components/Proven';
import { Button, Command, INPUT, Labelled, Panel } from '../../components/ui';
import { manage } from '../../manage';
import { useProtection } from '../../state';

type Done = { onDone: () => Promise<void> };

export function Join({ onDone }: Done) {
  const { run } = useProtection();
  const [line, setLine] = useState('');
  // The server gives one line to type: a person can paste it whole.
  const [url = '', code = ''] = line
    .replace(/^\s*hawkeye team join\s+/, '')
    .trim()
    .split(/\s+/);
  return (
    <div className="space-y-3 border-t border-hawk-border-subtle px-5 py-4 text-sm">
      <Labelled
        label="Join a team: paste the line its server gave"
        hint="It has the address of the server, then a code that works once."
      >
        <input
          className={`${INPUT} font-mono`}
          autoComplete="off"
          spellCheck={false}
          placeholder="https://server:8444 code"
          value={line}
          onChange={(event) => setLine(event.target.value)}
        />
      </Labelled>
      <ProvenButton
        look="primary"
        disabled={!/^https:\/\//.test(url) || code === ''}
        why={`${url} will answer for this machine, freeze it and set its policy, and receive a copy of the journal.`}
        onConfirm={async (own) => {
          const worked = await run(() => manage.joinTeam(url, code, own));
          await onDone();
          if (worked) setLine('');
          return worked;
        }}
      >
        Join this team
      </ProvenButton>
      <p className="text-hawk-text2">
        To start a server, on a machine without agents. It stays in a terminal, because it answers
        other machines:
      </p>
      <Command>hawkeye team serve --name &lt;host&gt;</Command>
    </div>
  );
}

export function Leave({ name, onDone }: Done & { name: string }) {
  const { run } = useProtection();
  return (
    <ProvenButton
      look="danger"
      why={`${name} no longer answers for this machine, and no longer keeps a copy of the journal. Its last policy stays in force.`}
      onConfirm={async (code) => {
        const worked = await run(() => manage.leaveTeam(code));
        await onDone();
        return worked;
      }}
    >
      Leave the team
    </ProvenButton>
  );
}

export function Invite({ onDone }: Done) {
  const { run } = useProtection();
  const [name, setName] = useState('');
  const [made, setMade] = useState<string | null>(null);
  return (
    <div className="space-y-3 border-t border-hawk-border-subtle px-5 py-4 text-sm">
      <div className="max-w-sm">
        <Labelled label="Add a machine: its name for the team">
          <input
            className={INPUT}
            autoComplete="off"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Labelled>
      </div>
      <ProvenButton
        look="primary"
        disabled={name.trim() === ''}
        why={`Whoever has the line joins as ${name}, once, within an hour.`}
        onConfirm={async (code) => {
          const worked = await run(async () => {
            const { url, invitation } = await manage.invite(name.trim(), code);
            setMade(`${url} ${invitation}`);
          });
          await onDone();
          if (worked) setName('');
          return worked;
        }}
      >
        Invite it
      </ProvenButton>
      {made && (
        <Once title="Paste this on the other machine" text={made} onClose={() => setMade(null)}>
          In its dashboard: Settings, Team. In its terminal: hawkeye team join, then this line.
        </Once>
      )}
    </div>
  );
}

export function RemoveMachine({ name, onDone }: Done & { name: string }) {
  const { run } = useProtection();
  return (
    <ProvenButton
      look="danger"
      why={`${name} is no longer listened to. What it sent stays in the journal.`}
      onConfirm={async (code) => {
        const worked = await run(() => manage.removeMachine(name, code));
        await onDone();
        return worked;
      }}
    >
      Remove
    </ProvenButton>
  );
}

export function Cluster() {
  const { run } = useProtection();
  const [hosts, setHosts] = useState('');
  const [url, setUrl] = useState('');
  const [cluster, setCluster] = useState('kubernetes');
  const [certificate, setCertificate] = useState<string | null>(null);
  const [made, setMade] = useState<{ text: string; observe: boolean } | null>(null);
  return (
    <Panel title="Kubernetes cluster">
      <div className="space-y-5 px-5 py-4 text-sm">
        <p className="text-hawk-text2">
          The cluster asks Hawkeye before each change, whatever program sends it. Two files to make
          here, then one program to leave running.
        </p>
        <div className="space-y-3">
          <div className="max-w-md">
            <Labelled label="1. Address of this machine for the cluster, a name or an IP">
              <input
                className={`${INPUT} font-mono`}
                value={hosts}
                onChange={(event) => setHosts(event.target.value)}
              />
            </Labelled>
          </div>
          <Button
            disabled={hosts.trim() === ''}
            onClick={() =>
              void run(async () => setCertificate((await manage.makeCertificate(hosts)).file))
            }
          >
            Make the certificate
          </Button>
          {certificate && (
            <p role="status" className="break-all text-hawk-text">
              Written, valid one year: {certificate}
            </p>
          )}
        </div>
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Labelled label="2. Address the cluster calls">
              <input
                className={`${INPUT} font-mono`}
                placeholder="https://10.0.0.5:8443"
                value={url}
                onChange={(event) => setUrl(event.target.value)}
              />
            </Labelled>
            <Labelled label="Name of the cluster in the policy">
              <input
                className={`${INPUT} font-mono`}
                value={cluster}
                onChange={(event) => setCluster(event.target.value)}
              />
            </Labelled>
          </div>
          <Button
            disabled={!url.startsWith('https://')}
            onClick={() => void run(async () => setMade(await manage.clusterFile(url, cluster)))}
          >
            Write the file for the cluster
          </Button>
          {made && (
            <Once
              title="Apply this to the cluster. Its address is a secret"
              text={made.text}
              onClose={() => setMade(null)}
            >
              {made.observe &&
                'The policy only observes, so the cluster will not wait for Hawkeye. Write it again once the policy blocks.'}
            </Once>
          )}
        </div>
        <div className="space-y-2">
          <p className="text-hawk-text2">3. Leave it running, away from the agents:</p>
          <Command>{`hawkeye admission serve --cluster ${/^[\w.-]+$/.test(cluster) ? cluster : 'kubernetes'} --host 0.0.0.0`}</Command>
        </div>
      </div>
    </Panel>
  );
}
