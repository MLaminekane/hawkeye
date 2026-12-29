import { useCallback, useEffect, useState } from 'react';
import { api, type McpData } from '../../api';
import { Code, ConfirmButton, Empty, Loading, Panel, Tag } from '../../components/ui';
import { useProtection } from '../../state';

const KINDS = {
  proxied: { tone: 'good', label: 'Checked' },
  direct: { tone: 'warn', label: 'Calls only' },
  remote: { tone: 'warn', label: 'Calls only' },
} as const;

export function McpTools() {
  const { can } = useProtection();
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
  return (
    <Panel title="MCP servers">
      {error && <Empty title={error} />}
      {!data && !error && <Loading />}
      {data && data.servers.length === 0 && held.length === 0 && (
        <Empty title={data.problem ?? 'No server in .mcp.json'} />
      )}
      {data && (
        <ul>
          {data.servers.map(({ name, kind }) => (
            <li
              key={name}
              className="flex flex-wrap items-center gap-3 border-b border-hawk-border-subtle px-4 py-2.5 text-sm last:border-b-0"
            >
              <span className="font-mono text-hawk-text">{name}</span>
              <Tag tone={KINDS[kind].tone}>{KINDS[kind].label}</Tag>
              <span className="text-hawk-text2">
                {kind === 'proxied' ? (
                  'Definitions are pinned, calls and results are checked.'
                ) : kind === 'direct' ? (
                  <>
                    To pin its tools, start it with{' '}
                    <Code>hawkeye mcp-proxy --name {name} -- …</Code>
                  </>
                ) : (
                  'A remote server: its tool definitions are not pinned.'
                )}
              </span>
            </li>
          ))}
          {held.map(({ server, tool, detail }) => (
            <li
              key={`${server}/${tool}`}
              className="flex flex-wrap items-center gap-3 border-b border-hawk-border-subtle px-4 py-2.5 text-sm last:border-b-0"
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
