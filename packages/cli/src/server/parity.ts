/**
 * Where each command of the terminal is in the dashboard. A test reads the real list of commands and
 * fails when one is missing here: a new command needs a place, or a reason.
 */

export interface Place {
  command: string;
  what: string;
  /** Page that does the same. */
  page?: string;
  /** Why it stays in a terminal, or in the settings of an agent. */
  why?: string;
}

/** The dashboard starts no agent: see decision 64. */
const STARTS = 'It starts a program. The dashboard never does: who reaches it could run anything.';
const STAYS = 'It answers other machines, so it belongs on one without agents, not behind a page.';
const AGENT = 'Agents call it, never a person.';

const settings = (part: string): string => `/settings?part=${part}`;
const inPage = (command: string, what: string, page: string): Place => ({ command, what, page });
const inTerminal = (command: string, what: string, why: string): Place => ({ command, what, why });

export const PLACES: Place[] = [
  // Setup
  inPage('init', 'Prepare a project', '/projects'),
  inPage('hooks install', 'Check the agents of a project', '/projects'),
  inPage('hooks uninstall', 'Stop checking them', '/projects'),
  inPage('hooks status', 'See which agents are checked', '/projects'),
  inPage('hooks print', 'Hooks for managed settings', '/projects'),
  inPage('doctor', 'Test the protection', settings('data')),
  inPage('service install', 'Keep the monitor running', settings('tools')),
  inPage('service uninstall', 'Stop it', settings('tools')),
  inPage('service status', 'See if it runs', settings('tools')),
  inPage('monitor', 'Watch in the background', settings('tools')),

  inPage('app install', 'Open the dashboard from an application', settings('tools')),
  inPage('app remove', 'Remove the application', settings('tools')),

  // Decide
  inPage('approve', 'Answer a request, and take back a permission', '/approvals'),
  inPage('approvers list', 'People who can say yes', settings('people')),
  inPage('approvers add', 'Give somebody a code', settings('people')),
  inPage('approvers remove', 'Take it back', settings('people')),
  inPage('work', 'See the last work session', '/projects'),
  inPage('work start', 'Work for a time without questions', '/projects'),
  inPage('work stop', 'Ask again', '/projects'),
  inPage('stop', 'Stop a session, or all of them', '/agents'),
  inPage('resume', 'Let it go on', '/agents'),
  inPage('freeze', 'Block every change', '/'),
  inPage('unfreeze', 'Allow changes again', '/'),
  inPage('key', 'API keys agents use without seeing them', settings('keys')),
  inPage('key add', 'Store a key', settings('keys')),
  inPage('key remove', 'Forget a key', settings('keys')),
  inPage('passport list', 'Mandates in force', '/agents'),
  inPage('passport show', 'One mandate', '/agents'),
  inPage('passport issue', 'Send an agent', '/agents'),
  inPage('passport revoke', 'End a mandate', '/agents'),

  // Rules
  inPage('policy init', 'Write the shared rules', settings('protection')),
  inPage('policy import', 'Replace them with a file', settings('protection')),
  inPage('policy export', 'Save them as a file', settings('protection')),
  inPage('policy check', 'Check the file', settings('protection')),
  inPage('policy show', 'Read the rules', settings('protection')),
  inPage('policy test', 'See the answer for a command, without running it', '/policy'),
  inPage('policy trust', 'Accept settings of a project', '/projects'),
  inPage('governor status', 'Policy in force', '/policy'),
  inPage('governor init', 'Start from the template', '/policy'),
  inPage('governor lint', 'Check a policy', '/policy'),
  inPage('governor simulate', 'What it would change', '/policy'),
  inPage('governor apply', 'Put a policy in force', '/policy'),
  inPage('governor show', 'Text of a version', '/policy'),
  inPage('governor history', 'Every version', '/policy'),
  inPage('governor rollback', 'Go back to one', '/policy'),
  inPage('governor shims install', 'Stand in front of kubectl, terraform, aws', settings('tools')),
  inPage('governor shims remove', 'Step aside', settings('tools')),
  inPage('governor keygen', 'Make a key to sign policies', '/policy'),
  inPage('governor sign', 'Sign a policy', '/policy'),
  inPage('governor trust-signer', 'Only accept signed policies', '/policy'),
  inPage('mcp-tools', 'Accept the tools of an MCP server', settings('protection')),
  inPage('mcp-proxy', 'Stand in front of an MCP server', settings('protection')),

  // Read
  inPage('audit list', 'What happened', '/activity'),
  inPage('audit verify', 'Check the journal', '/journal'),
  inPage('audit export', 'Journal for a SIEM', '/journal'),
  inPage('audit prune', 'Remove old entries', settings('data')),
  inPage('journal list', 'What happened', '/activity'),
  inPage('journal sent', 'What left, and for whom', '/journal'),
  inPage('journal incident', 'What happened around an event', '/journal'),
  inPage('journal report', 'The week in one page', '/journal'),
  inPage('journal export', 'Signed copy', '/journal'),
  inPage('journal verify', 'Check a copy somebody gave you', '/journal'),
  inPage('explain', 'A request or an event in words', '/journal'),

  // Watch
  inPage('machine', 'Programs, connections and agents', '/sentinel'),
  inPage('machine close', 'Close an incident', '/sentinel'),
  inPage('machine known', 'Say that it is normal', '/sentinel'),
  inPage('machine exceptions', 'What you said is normal', '/sentinel'),
  inPage('machine pause', 'Pause a program', '/sentinel'),
  inPage('machine continue', 'Let it go on', '/sentinel'),
  inPage('inventory', 'What changed on this machine', '/sentinel?view=inventory'),
  inPage('honeytokens list', 'Traps in place', '/sentinel?view=inventory'),
  inPage('honeytokens plant', 'Plant traps', '/sentinel?view=inventory'),
  inPage('honeytokens remove', 'Remove them', '/sentinel?view=inventory'),
  inPage('inspect-app', 'What an application contains', '/apps'),
  inPage('shield status', 'List of bad packages', '/packages'),
  inPage('shield scan', 'Look for them in the project', '/packages'),
  inPage('shield update', 'Get a newer list', '/packages'),
  inPage('shield add', 'Add one by hand', '/packages'),
  inPage('shield disable', 'Remove the hook of older versions', '/packages'),

  // Sessions
  inPage('sessions', 'Recorded sessions', '/sessions'),
  inPage('stats', 'Totals', '/sessions'),
  inPage('report', 'What the sessions did', '/sessions'),
  inPage('inspect', 'One session', '/sessions'),
  inPage('replay', 'Play it again', '/sessions'),
  inPage('analyze', 'Why it went wrong', '/sessions'),
  inPage('compare', 'Two sessions side by side', '/compare'),
  inPage('revert', 'Put a file back', '/sessions'),
  inPage('end', 'Close a session', '/sessions'),
  inPage('restart', 'Start it again', '/sessions'),
  inPage('export', 'Save it as a file', '/sessions'),
  inPage('otel-export', 'Send it to your tracing tool', '/sessions'),
  inPage('ci', 'Report for a pull request', '/sessions'),

  // People and machines
  inPage('access link', 'Sign somebody in', settings('people')),
  inPage('access token', 'Token for a script', settings('people')),
  inPage('access list', 'Who has access', settings('people')),
  inPage('access remove', 'End an access', settings('people')),
  inPage('team status', 'Does the server answer', settings('team')),
  inPage('team invite', 'Add a machine', settings('team')),
  inPage('team list', 'Machines of the team', settings('team')),
  inPage('team remove', 'Remove a machine', settings('team')),
  inPage('team join', 'Follow a team server', settings('team')),
  inPage('team leave', 'Stop following it', settings('team')),
  inPage('admission cert', 'Certificate for a cluster', settings('team')),
  inPage('admission manifest', 'What to apply to the cluster', settings('team')),

  // Not here, and why
  inTerminal(
    'serve',
    'Open this dashboard',
    'Something has to start the page first. On a Mac, the application does it: see Tools and monitor.',
  ),
  inTerminal('run', 'Start an agent behind the governor, or contained', STARTS),
  inTerminal('record', 'Record a program without hooks', STARTS),
  inTerminal('leak-test', 'Give a program fake secrets and see what leaves', STARTS),
  inTerminal('team serve', 'Start the server of a team', STAYS),
  inTerminal('admission serve', 'Answer a Kubernetes cluster', STAYS),
  inTerminal('governor slack', 'Ask the approvers on Slack', STAYS),
  inTerminal('key serve', 'Open the door of the keys', 'Not needed when the monitor runs.'),
  inTerminal('passport delegate', 'Give a sub-agent a narrower mandate', AGENT),
  inTerminal('hook-handler', 'Check one action', AGENT),
  inTerminal('mcp', 'Let an agent question Hawkeye', AGENT),
];
