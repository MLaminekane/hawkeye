/** Puts Hawkeye in front of an MCP server of `.mcp.json`, or takes it away. */

import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CLI_ENTRY } from './guard.js';
import { getStableNodePath, hookProgram } from './hook-config.js';

interface Server {
  command?: string;
  args?: string[];
  url?: string;
}

export function proxyServer(project: string, name: string, on: boolean): void {
  const file = join(project, '.mcp.json');
  const settings = JSON.parse(readFileSync(file, 'utf8')) as {
    mcpServers?: Record<string, Server>;
  };
  const servers = settings.mcpServers ?? {};
  const server = Object.hasOwn(servers, name) ? servers[name] : undefined;
  if (!server) throw new Error(`No server ${name} in .mcp.json`);
  if (server.url || !server.command)
    throw new Error('A remote server is not started here: Hawkeye cannot stand in front of it');
  const words = [server.command, ...(server.args ?? [])];
  const at = words.indexOf('mcp-proxy');
  if (on) {
    if (at >= 0) throw new Error('It already goes through Hawkeye');
    // The file is shared through git: the plain name, when it protects.
    const [command, ...first] =
      hookProgram('project') === 'hawkeye' ? ['hawkeye'] : [getStableNodePath(), CLI_ENTRY];
    servers[name] = {
      ...server,
      command: command!,
      args: [...first, 'mcp-proxy', '--name', name, '--', ...words],
    };
  } else {
    const start = words.indexOf('--', at);
    if (at < 0 || start < 0 || !words[start + 1]) throw new Error('It does not go through Hawkeye');
    servers[name] = { ...server, command: words[start + 1]!, args: words.slice(start + 2) };
  }
  const temporary = `${file}.hawkeye-tmp`;
  writeFileSync(temporary, `${JSON.stringify(settings, null, 2)}\n`);
  renameSync(temporary, file);
}
