import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { SessionData } from '../../api';
import { ProvenButton } from '../../components/Proven';
import { Button, ConfirmButton, INPUT, Labelled, Panel } from '../../components/ui';
import { manage } from '../../manage';
import { useProtection } from '../../state';
import { save } from '../journal/save';

/** What is done rarely with a session, out of the way of the buttons that are used each day. */
export function MoreActions({ session }: { session: SessionData }) {
  const { can, run } = useProtection();
  const navigate = useNavigate();
  const [endpoint, setEndpoint] = useState('');
  const [said, setSaid] = useState<string | null>(null);
  const keep = (format: 'html' | 'otlp') =>
    void run(async () => {
      const { name, text } = await manage.sessionFile(session.id, format);
      save(name, text, format === 'html' ? 'text/html' : 'application/json');
    });
  const open = session.status === 'recording' || session.status === 'paused';
  return (
    <Panel title="Keep it, send it, start it again">
      <div className="space-y-4 px-5 py-4 text-sm">
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => keep('html')}>Save as a web page</Button>
          <Button onClick={() => keep('otlp')}>Save as OpenTelemetry</Button>
          {open && can('operator') && (
            <ConfirmButton
              question="Close the recording? It does not stop the agent."
              onConfirm={() => void run(() => manage.closeSession(session.id))}
            >
              Close the recording
            </ConfirmButton>
          )}
          {can('admin') && (
            <ConfirmButton
              look="plain"
              question="Every open recording of this project closes, and a new one starts with this objective. Go on?"
              onConfirm={() =>
                void run(async () => {
                  const { id } = await manage.restartSession(session.id);
                  navigate(`/session/${id}`);
                })
              }
            >
              Record again with this objective
            </ConfirmButton>
          )}
        </div>
        {can('admin') && (
          <div className="space-y-3">
            <Labelled label="Send it to your tracing tool: Tempo, Jaeger, Datadog, Honeycomb">
              <input
                className={`${INPUT} font-mono`}
                type="url"
                placeholder="http://localhost:4318/v1/traces"
                value={endpoint}
                onChange={(event) => setEndpoint(event.target.value)}
              />
            </Labelled>
            <ProvenButton
              disabled={endpoint.trim() === ''}
              why={`The steps of this session, with their commands and paths, go to ${endpoint.trim()}.`}
              onConfirm={(code) =>
                run(async () => {
                  const { spans } = await manage.sendSession(session.id, endpoint.trim(), code);
                  setSaid(`${spans} spans sent.`);
                })
              }
            >
              Send the traces
            </ProvenButton>
          </div>
        )}
        {said && (
          <p role="status" className="text-hawk-text">
            {said}
          </p>
        )}
      </div>
    </Panel>
  );
}
