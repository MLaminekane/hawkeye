/** Every command of the terminal. `server/parity.ts` says where each one is in the dashboard. */

import { Command } from 'commander';
import { admissionCommand } from './commands/admission.js';
import { analyzeCommand } from './commands/analyze.js';
import { appCommand } from './commands/app.js';
import {
  approveCommand,
  auditCommand,
  doctorCommand,
  resumeCommand,
  stopCommand,
} from './commands/control.js';
import { mcpProxyCommand, mcpToolsCommand } from './commands/mcp-proxy.js';
import { monitorCommand, serviceCommand } from './commands/monitor.js';
import { ciCommand } from './commands/ci.js';
import { initCommand } from './commands/init.js';
import {
  approversCommand,
  freezeCommand,
  governorCommand,
  runCommand,
  unfreezeCommand,
} from './commands/governor.js';
import { keyCommand } from './commands/key.js';
import { leakTestCommand } from './commands/leak-test.js';
import { machineCommand } from './commands/machine.js';
import { workCommand } from './commands/work.js';
import { honeytokensCommand, inspectAppCommand, inventoryCommand } from './commands/watch.js';
import { journalCommand } from './commands/journal.js';
import { passportCommand } from './commands/passport.js';
import { compareCommand } from './commands/compare.js';
import { explainCommand } from './commands/explain.js';
import { endCommand } from './commands/end.js';
import { exportCommand } from './commands/export.js';
import { hookHandlerCommand } from './commands/hook-handler.js';
import { hooksCommand } from './commands/hooks.js';
import { inspectCommand } from './commands/inspect.js';
import { mcpCommand } from './commands/mcp.js';
import { otelExportCommand } from './commands/otel-export.js';
import { policyCommand } from './commands/policy.js';
import { recordCommand } from './commands/record.js';
import { replayCommand } from './commands/replay.js';
import { reportCommand } from './commands/report.js';
import { restartCommand } from './commands/restart.js';
import { revertCommand } from './commands/revert.js';
import { accessCommand, serveCommand } from './commands/serve.js';
import { sessionsCommand } from './commands/sessions.js';
import { statsCommand } from './commands/stats.js';
import { shieldCommand } from './commands/shield.js';
import { teamCommand } from './commands/team.js';

const byName = (left: Command, right: Command): number => left.name().localeCompare(right.name());

export function createProgram(version: string): Command {
  const program = new Command().enablePositionalOptions();

  program
    .name('hawkeye')
    .description('Guardrails and a flight recorder for AI agents')
    .version(version);

  [
    accessCommand,
    admissionCommand,
    analyzeCommand,
    appCommand,
    approveCommand,
    approversCommand,
    auditCommand,
    ciCommand,
    compareCommand,
    doctorCommand,
    endCommand,
    explainCommand,
    exportCommand,
    freezeCommand,
    governorCommand,
    honeytokensCommand,
    hookHandlerCommand,
    hooksCommand,
    initCommand,
    inspectAppCommand,
    inspectCommand,
    inventoryCommand,
    keyCommand,
    leakTestCommand,
    machineCommand,
    journalCommand,
    mcpCommand,
    mcpProxyCommand,
    mcpToolsCommand,
    monitorCommand,
    otelExportCommand,
    passportCommand,
    policyCommand,
    recordCommand,
    replayCommand,
    reportCommand,
    restartCommand,
    resumeCommand,
    revertCommand,
    runCommand,
    serveCommand,
    serviceCommand,
    sessionsCommand,
    shieldCommand,
    statsCommand,
    stopCommand,
    teamCommand,
    unfreezeCommand,
    workCommand,
  ]
    .sort(byName)
    .forEach((command) => program.addCommand(command));
  return program;
}
