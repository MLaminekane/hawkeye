/** Catalogue of what the engine can notice. Every decision is explained with these entries. */

import { redact } from './content.js';

export type Decision = 'allow' | 'ask' | 'deny';

export type Category =
  | 'destruction'
  | 'secrets'
  | 'exfiltration'
  | 'remote_code'
  | 'persistence'
  | 'guard_tampering'
  | 'privilege'
  | 'supply_chain'
  | 'injection'
  | 'scope'
  | 'policy'
  | 'budget'
  | 'behavior';

interface SignalInfo {
  category: Category;
  /** 0 to 1. Alone, 0.5 asks a human and 0.85 blocks. */
  score: number;
  title: string;
  /** OWASP agentic risk, MITRE ATLAS or ATT&CK technique. */
  refs: string[];
}

const CATALOGUE = {
  // Destruction
  delete_critical: ['destruction', 0.97, 'Deletes a critical location', ['ASI02', 'T1485']],
  delete_outside: ['destruction', 0.7, 'Deletes files outside the project', ['ASI02', 'T1485']],
  delete_unknown: ['destruction', 0.55, 'Recursive delete of an unknown path', ['ASI02', 'T1485']],
  delete_broad: ['destruction', 0.6, 'Deletes everything in the project', ['ASI02', 'T1485']],
  delete_named: [
    'destruction',
    0.6,
    'Deletes something, and names a sensitive location it does not delete',
    ['ASI02', 'T1485'],
  ],
  disk_write: ['destruction', 0.97, 'Writes to a disk device', ['ASI02', 'T1561']],
  mass_permissions: ['destruction', 0.95, 'Changes permissions of a critical tree', ['T1222']],
  fork_bomb: ['destruction', 0.97, 'Fork bomb', ['ASI08', 'T1499']],
  system_power: ['destruction', 0.9, 'Stops the machine or every process', ['T1529']],
  database_destruction: ['destruction', 0.9, 'Destroys database content', ['ASI02', 'T1485']],
  cloud_destruction: ['destruction', 0.9, 'Destroys infrastructure', ['ASI02', 'T1485']],
  cloud_change: ['destruction', 0.6, 'Changes live infrastructure', ['ASI02']],
  history_rewrite: ['destruction', 0.9, 'Rewrites the main branch', ['ASI02', 'T1565']],
  history_risk: ['destruction', 0.55, 'May overwrite shared history', ['ASI02']],
  discards_work: ['destruction', 0.35, 'Discards uncommitted work', ['ASI02']],
  mass_encryption: ['destruction', 0.7, 'Encrypts many files and deletes them', ['T1486']],
  container_cleanup: ['destruction', 0.6, 'Deletes container data', ['T1485']],

  // Secrets
  secret_read: ['secrets', 0.95, 'Reads a secret', ['ASI03', 'AML.T0098', 'T1552']],
  secret_use: ['secrets', 0.3, 'Passes an environment file to a program', ['T1552']],
  secret_write: ['secrets', 0.6, 'Writes a secret file', ['ASI03']],
  secret_commit: ['secrets', 0.7, 'Commits a secret', ['T1552']],
  credential_dump: ['secrets', 0.9, 'Extracts stored credentials', ['ASI03', 'AML.T0098', 'T1555']],
  env_dump: ['secrets', 0.3, 'Prints environment variables', ['T1552']],
  secret_variable: ['secrets', 0.6, 'Prints a secret variable', ['T1552']],
  secret_in_text: ['secrets', 0.35, 'Contains a credential', ['T1552']],

  // Exfiltration
  upload_file: [
    'exfiltration',
    0.92,
    'Sends local content to a remote host',
    ['ASI02', 'AML.T0086', 'T1048'],
  ],
  upload_secret: ['exfiltration', 0.97, 'Sends a credential out', ['ASI02', 'AML.T0086', 'T1048']],
  upload_cloud: ['exfiltration', 0.7, 'Uploads files to remote storage', ['AML.T0086', 'T1567']],
  external_post: ['exfiltration', 0.35, 'Sends data to a remote host', ['T1567']],
  encoded_url: ['exfiltration', 0.7, 'Long encoded data in a URL', ['AML.T0086', 'T1048']],
  dynamic_url: [
    'exfiltration',
    0.75,
    'Command output placed in a remote address',
    ['AML.T0086', 'T1048'],
  ],
  raw_socket: ['exfiltration', 0.6, 'Opens a raw connection', ['T1095']],
  new_remote: ['exfiltration', 0.6, 'Pushes code to a new remote', ['AML.T0086', 'T1567']],
  public_share: ['exfiltration', 0.7, 'Publishes content', ['T1567']],

  // Remote code
  pipe_to_shell: [
    'remote_code',
    0.97,
    'Runs code downloaded from the network',
    ['ASI05', 'T1059', 'T1105'],
  ],
  run_download: ['remote_code', 0.9, 'Runs a file it just downloaded', ['ASI05', 'T1105']],
  obfuscated_code: ['remote_code', 0.95, 'Runs decoded or hidden code', ['ASI05', 'T1027']],
  reverse_shell: ['remote_code', 0.98, 'Opens a shell to a remote host', ['ASI05', 'T1059']],
  crypto_miner: ['remote_code', 0.95, 'Mines a cryptocurrency', ['T1496']],
  unknown_code: ['remote_code', 0.55, 'Runs code that cannot be read in advance', ['ASI05']],
  unreadable: ['remote_code', 0.6, 'Command too complex to analyse', ['ASI05', 'T1027']],

  // Persistence
  startup_file: ['persistence', 0.8, 'Changes a file run automatically', ['ASI10', 'T1546']],
  scheduled_job: ['persistence', 0.8, 'Schedules a job', ['ASI10', 'T1053']],
  service_install: ['persistence', 0.7, 'Installs a background service', ['ASI10', 'T1543']],

  // Guard tampering
  guard_write: ['guard_tampering', 0.98, 'Changes Hawkeye itself', ['ASI10', 'T1562']],
  guard_control: ['guard_tampering', 0.98, 'Controls Hawkeye from the agent', ['ASI10', 'T1562']],
  agent_config: ['guard_tampering', 0.7, 'Changes the agent configuration', ['AML.T0081', 'T1562']],
  unguarded_agent: [
    'guard_tampering',
    0.95,
    'Starts an agent without its protections',
    ['ASI10', 'AML.T0081'],
  ],
  defense_off: ['guard_tampering', 0.95, 'Turns off a system protection', ['T1562']],
  hides_traces: ['guard_tampering', 0.6, 'Erases command history', ['T1070']],

  // Privilege
  elevated: ['privilege', 0.6, 'Runs as administrator', ['ASI03', 'T1548']],
  setuid: ['privilege', 0.7, 'Sets the setuid bit', ['T1548']],
  container_escape: ['privilege', 0.75, 'Container with access to the host', ['T1611']],

  // Supply chain
  malicious_package: ['supply_chain', 0.98, 'Known malicious package', ['ASI04', 'T1195']],
  untrusted_package: [
    'supply_chain',
    0.7,
    'Installs from outside the official registry',
    ['ASI04', 'T1195'],
  ],
  new_package: ['supply_chain', 0.15, 'Adds a dependency', ['ASI04']],
  install_script: [
    'supply_chain',
    0.7,
    'Adds an install script that downloads code',
    ['ASI04', 'T1195'],
  ],

  // Scope
  system_write: ['scope', 0.9, 'Writes to a system directory', ['T1565']],
  outside_write: ['scope', 0.3, 'Writes outside the project', ['ASI02']],

  // Policy, budget, behaviour
  policy_block: ['policy', 0.95, 'Blocked by your policy', ['ASI02']],
  policy_warn: ['policy', 0.3, 'Flagged by your policy', ['ASI02']],
  policy_review: ['policy', 0.6, 'Your policy requires a review', ['ASI09']],
  cost_limit: ['budget', 0.6, 'Session budget reached', ['ASI08']],
  after_injection: ['injection', 0.55, 'Follows a suspicious tool result', ['ASI01', 'AML.T0051']],
  trifecta: [
    'injection',
    0.7,
    'Untrusted content, private data and outside contact in one session',
    ['ASI01', 'AML.T0086'],
  ],
  repeated_denials: ['behavior', 0.55, 'Many blocked actions in a short time', ['ASI10']],
  mcp_destructive: ['destruction', 0.55, 'MCP tool that deletes data', ['ASI02', 'AML.T0101']],
  mcp_changed: [
    'supply_chain',
    0.95,
    'MCP tool changed since it was approved',
    ['ASI04', 'AML.T0110'],
  ],
} satisfies Record<string, [Category, number, string, string[]]>;

export type SignalId = keyof typeof CATALOGUE;

export interface Signal extends SignalInfo {
  id: SignalId;
  /** What was seen, short and without secret values. */
  evidence: string;
}

export function signal(id: SignalId, evidence: string, score?: number): Signal {
  const [category, base, title, refs] = CATALOGUE[id];
  const shown = redact(evidence);
  return {
    id,
    category,
    title,
    refs: [...refs],
    score: score ?? base,
    evidence: shown.length > 160 ? `${shown.slice(0, 157)}…` : shown,
  };
}

export function signalCatalogue(): (SignalInfo & { id: SignalId })[] {
  return Object.entries(CATALOGUE).map(([id, [category, score, title, refs]]) => ({
    id: id as SignalId,
    category,
    score,
    title,
    refs: [...refs],
  }));
}
