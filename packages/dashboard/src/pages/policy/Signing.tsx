import { useState } from 'react';
import type { GovernorData } from '../../api';
import { Once, ProvenButton } from '../../components/Proven';
import { Button, INPUT, Labelled, Panel } from '../../components/ui';
import { manage } from '../../manage';
import { useProtection } from '../../state';
import { save } from '../journal/save';

/** One policy for several machines: signed on one, accepted by the others because of its key. */
export function Signing({ data, onDone }: { data: GovernorData; onDone: () => Promise<void> }) {
  const { run } = useProtection();
  const [name, setName] = useState('');
  const [trusted, setTrusted] = useState('');
  const [key, setKey] = useState('');
  const [made, setMade] = useState<{ privateKey: string; publicKey: string } | null>(null);
  const source = data.active?.source ?? null;
  return (
    <Panel title="The same policy on several machines">
      <div className="grid gap-8 px-5 py-4 text-sm lg:grid-cols-2">
        <section className="space-y-3">
          <h3 className="font-medium text-hawk-text">Sign</h3>
          <p className="text-hawk-text2">
            Do this on a machine where no agent runs. Hawkeye keeps no copy of the private key.
          </p>
          <Button onClick={() => void run(async () => setMade(await manage.makeSigner()))}>
            Make a pair of keys
          </Button>
          {made && (
            <>
              <Once
                title="Private key: keep it in your password manager"
                text={made.privateKey}
                onClose={() => setMade(null)}
              />
              <Once
                title="Public key: give it to the other machines"
                text={made.publicKey}
                onClose={() => setMade(null)}
              />
            </>
          )}
          <Labelled label="Your private key, to sign the policy in force">
            <textarea
              className={`${INPUT} font-mono text-xs`}
              rows={3}
              spellCheck={false}
              autoComplete="off"
              value={key}
              onChange={(event) => setKey(event.target.value)}
            />
          </Labelled>
          <Button
            disabled={key.trim() === '' || source === null}
            onClick={() =>
              void run(async () => {
                const { text } = await manage.sign(key, source!);
                save('hawkeye.signed.json', text, 'application/json');
              }).then(() => setKey(''))
            }
          >
            Save the signed policy
          </Button>
          {source === null && (
            <p className="text-hawk-text2">Apply a policy here first: it is the one you sign.</p>
          )}
        </section>
        <section className="space-y-3">
          <h3 className="font-medium text-hawk-text">Accept</h3>
          <p className="text-hawk-text2">
            {data.signers.length > 0
              ? `This machine only accepts policies signed by ${data.signers.join(', ')}. Paste the signed file in “Change the policy”.`
              : 'This machine accepts a policy from any admin. With a key, it only accepts signed ones.'}
          </p>
          <Labelled label="Who signs">
            <input
              className={INPUT}
              autoComplete="off"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </Labelled>
          <Labelled label="Their public key">
            <input
              className={`${INPUT} font-mono`}
              autoComplete="off"
              spellCheck={false}
              value={trusted}
              onChange={(event) => setTrusted(event.target.value)}
            />
          </Labelled>
          <ProvenButton
            disabled={name.trim() === '' || trusted.trim() === ''}
            why={`From now on, a policy that ${name} did not sign is refused here, also when you write it yourself.`}
            onConfirm={async (code) => {
              const worked = await run(() => manage.trustSigner(name.trim(), trusted.trim(), code));
              await onDone();
              return worked;
            }}
          >
            Only accept this signature
          </ProvenButton>
        </section>
      </div>
    </Panel>
  );
}
