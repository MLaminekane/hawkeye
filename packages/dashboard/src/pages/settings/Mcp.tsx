import { useCallback, useEffect, useState } from 'react';
import { api, type McpData } from '../../api';
import { ProvenButton } from '../../components/Proven';
import { Button, ConfirmButton, Empty, Loading, Panel, Tag } from '../../components/ui';
import { manage } from '../../manage';
import { useProtection } from '../../state';

const KINDS = {
  proxied: { tone: 'good', label: 'Checked' },
  direct: { tone: 'warn', label: 'Calls only' },
  remote: { tone: 'warn', label: 'Calls only' },
} as const;

export function McpTools() {
  const { can, run } = useProtection();
  const [changed, setChanged] = useState(false);
  const [data, setData] = useState<McpData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    setError(null);
    try {
      setData(await api.mcp());
    } catch (cause) {
      setError((cause as Error).message);
    }
  }, []);
  useEffect(() => void load(), [load]);
  const held = data?.tools.filter((tool) => tool.status !== 'ok') ?? [];
  const accept = async (server: string, tool: string) => {
    try {
      await api.acceptTool(server, tool);
      await load();
    } catch (cause) {
      setError((cause as Error).message);
    }
  };
  const change = async (action: () => Promise<unknown>) => {
    const worked = await run(action);
    await load();
    setChanged(worked);
    return worked;
  };
  return (
    <Panel title="MCP servers">
      {changed && (
        <p role="status" className="px-5 pt-3 text-sm text-hawk-text">
          Written in .mcp.json. Restart the agent: it starts its servers when it starts.
        </p>
      )}
      {error && <Empty title={error} />}
      {!data && !error && <Loading />}
      {data && data.servers.length === 0 && held.length === 0 && (
        <Empty title={data.problem ?? 'No server in .mcp.json'} />
      )}
      {data && (
        <ul>
          {data.servers.map(({ name, kind }) => (
            <li key={name} className="flex flex-wrap items-center gap-3 row px-5 py-2.5 text-sm">
              <span className="font-mono text-hawk-text">{name}</span>
              <Tag tone={KINDS[kind].tone}>{KINDS[kind].label}</Tag>
              <span className="text-hawk-text2">
                {kind === 'proxied'
                  ? 'Definitions are pinned, calls and results are checked.'
                  : kind === 'direct'
                    ? 'Its calls are checked. Its tools can change without anybody knowing.'
                    : 'A remote server: its tool definitions are not pinned.'}
              </span>
              {can('admin') && kind === 'direct' && (
                <Button onClick={() => void change(() => manage.proxy(name))}>
                  Put Hawkeye in front
                </Button>
              )}
              {can('admin') && kind === 'proxied' && (
                <ProvenButton
                  look="danger"
                  why={`The tools of ${name} are no longer pinned, and its results are no longer checked.`}
                  onConfirm={(code) => change(() => manage.unproxy(name, code))}
                >
                  Step aside
                </ProvenButton>
              )}
            </li>
          ))}
          {held.map(({ server, tool, detail }) => (
            <li
              key={`${server}/${tool}`}
              className="flex flex-wrap items-center gap-3 row px-5 py-2.5 text-sm"
            >
              <Tag tone="bad">Hidden</Tag>
              <span className="font-mono text-hawk-text">
                {server} / {tool}
              </span>
              <span className="min-w-0 flex-1 text-hawk-text2">{detail}</span>
              {can('admin') && (
                <ConfirmButton
                  question="Trust its current definition?"
                  onConfirm={() => void accept(server, tool)}
                >
                  Accept
                </ConfirmButton>
              )}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
