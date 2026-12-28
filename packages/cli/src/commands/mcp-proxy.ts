/** hawkeye mcp-proxy and hawkeye mcp-tools */

import { basename } from 'node:path';
import chalk from 'chalk';
import { Command } from 'commander';
import { GuardStore } from '@mklamine/hawkeye-core/protection';
import { findProject } from '../guard.js';
import { acceptTools, McpProxy } from '../mcp-proxy.js';
import { person, printable, refuseInsideAgent } from './control.js';

export const mcpProxyCommand = new Command('mcp-proxy')
  .description('run a local MCP server and check its tools, its calls and its results')
  .argument('<command...>', 'how to start the server, after --')
  .option('--name <name>', 'name of the server, as in the settings of the agent')
  .passThroughOptions()
  .action(async ([command, ...args]: string[], options: { name?: string }) => {
    const proxy = new McpProxy({
      name: (options.name ?? basename(command!)).replace(/[^\w.-]/g, '_'),
      command: command!,
      args,
      project: findProject(process.cwd()),
    });
    const code = await proxy.run();
    process.stdout.write('', () => process.exit(code));
  });

export const mcpToolsCommand = new Command('mcp-tools')
  .description('list the MCP tools seen by the proxy, and accept the ones it holds back')
  .argument('[server]', 'only this server')
  .argument('[tool]', 'only this tool')
  .option('--accept', 'accept the current definitions')
  .action((server?: string, tool?: string, options: { accept?: boolean } = {}) => {
    if (options.accept) refuseInsideAgent();
    const store = new GuardStore();
    try {
      if (options.accept) {
        if (!server) throw new Error('Name the server to accept');
        const accepted = acceptTools(store, server, person(), tool);
        console.log(
          accepted.length > 0
            ? `  Accepted: ${accepted.join(', ')}. Restart the agent.`
            : '  Nothing to accept.',
        );
        return;
      }
      const tools = store
        .mcpTools()
        .filter((t) => (!server || t.server === server) && (!tool || t.tool === tool));
      if (tools.length === 0) console.log('  No tool seen yet.');
      for (const item of tools)
        console.log(
          `  ${item.status === 'ok' ? chalk.green('accepted') : chalk.red('held    ')} ${item.server} ${printable(item.tool)}${item.detail ? `\n           ${printable(item.detail)}` : ''}`,
        );
    } catch (error) {
      console.error(chalk.red(`  ${(error as Error).message}`));
      process.exitCode = 1;
    } finally {
      store.close();
    }
  });
