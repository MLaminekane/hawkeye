/**
 * Claude Code Hook Handler
 *
 * Invoked by Claude Code hooks (PreToolUse, PostToolUse, Stop).
 * Reads JSON from stdin, evaluates guardrails, records events with full data
 * capture including Bash output, LLM cost estimation, and drift detection.
 *
 * Usage:
 *   hawkeye hook-handler --event PreToolUse   (stdin: JSON from Claude Code)
 *   hawkeye hook-handler --event PostToolUse  (stdin: JSON from Claude Code)
 *   hawkeye hook-handler --event Stop         (stdin: JSON from Claude Code)
 */

import { Command } from 'commander';
import { join, extname } from 'node:path';
import { execSync } from 'node:child_process';
import {
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  statSync,
  unlinkSync,
  openSync,
  readSync,
  fstatSync,
  closeSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import {
  Storage,
  scoreHeuristic,
  slidingDriftScore,
  scanContent,
  evaluateAndCorrect,
  buildCorrectionHint,
  getDefaultAutocorrectConfig,
  isInstallCommand,
  detectPackageManager,
  runAudit,
  postCommandEgressScan,
  loadIocDatabase,
  matchDomain,
  scanPackages,
  parseInstallCommand,
} from '@mklamine/hawkeye-core';
import type {
  TraceEvent,
  EventType,
  DriftFlag,
  AutocorrectConfig,
  AutocorrectContext,
  CorrectionRecord,
  VulnSeverity,
} from '@mklamine/hawkeye-core';
import { getDeveloperName } from '../config.js';
import {
  analyzeImpact,
  formatImpactPreview,
  shouldBlockAction,
  shouldWarnAction,
} from '../impact.js';
import type { ImpactPreview } from '../impact.js';
import { loadPolicy, policyToGuardrailConfig } from '../policy.js';

// ── Cost estimation ──
// Used when neither the hook payload nor the transcript names a model.
const DEFAULT_MODEL = DEFAULT_CLAUDE_MODEL;

function getGitBranch(): string | undefined {
  try {
    return (
      execSync('git rev-parse --abbrev-ref HEAD', {
        encoding: 'utf-8',
        timeout: 3000,
        stdio: ['pipe', 'pipe', 'pipe'],
      }).trim() || undefined
    );
  } catch {
    return undefined;
  }
}
function estimateTokens(text: string): number {
  // ~4 chars per token for English/code
  return Math.ceil((text?.length || 0) / 4);
}

interface MessageTokens {
  input: number;
  output: number;
  cacheCreate?: number;
  cacheRead?: number;
}

let costRegistry: LlmCostRegistry | undefined;

function getCostRegistry(): LlmCostRegistry {
  if (!costRegistry) {
    try {
      costRegistry = loadLlmCostRegistry();
    } catch {
      // An unreadable custom registry must not stop the hook from recording.
      costRegistry = DEFAULT_LLM_COST_REGISTRY;
    }
  }
  return costRegistry;
}

/** Cost of one API response, cache rates included. Unknown models use the default's rates. */
export function estimateMessageCost(
  model: string,
  { input, output, cacheCreate = 0, cacheRead = 0 }: MessageTokens,
): number {
  const registry = getCostRegistry();
  return estimateCostBreakdown({
    model: resolveModelPricing(model, registry) ? model : DEFAULT_MODEL,
    inputTokens: input + cacheCreate + cacheRead,
    outputTokens: output,
    cacheCreationInputTokens: cacheCreate,
    cacheReadInputTokens: cacheRead,
    registry,
  }).totalUsd;
}

// ── Claude Code JSONL reader — real token usage ──

interface ClaudeCodeUsageResult {
  inputTokens: number;
  outputTokens: number;
  cacheCreateTokens: number;
  cacheReadTokens: number;
  costUsd: number;
  model: string;
  messageId: string | null;
  newOffset: number;
}

/**
 * Read real token usage from Claude Code's JSONL conversation files.
 * Claude Code writes every API response (with full usage data) to:
 *   ~/.claude/projects/<encoded-cwd>/<sessionId>.jsonl
 *
 * Reads from `fromOffset` to end-of-file for efficiency (avoids re-parsing
 * the entire file on each hook invocation). Returns the delta usage since
 * the last read plus the latest assistant message ID (to deduplicate
 * multi-tool responses from a single API call).
 */
export function readClaudeCodeUsage(
  claudeSessionId: string,
  fromOffset: number,
  transcriptPath?: string,
): ClaudeCodeUsageResult | null {
  // Hooks receive the transcript path; rebuild it only when it is missing.
  // Claude Code encodes the project path by replacing / with -
  const jsonlPath =
    transcriptPath ||
    join(
      homedir(),
      '.claude',
      'projects',
      process.cwd().replace(/\//g, '-'),
      `${claudeSessionId}.jsonl`,
    );

  if (!existsSync(jsonlPath)) return null;

  try {
    const fd = openSync(jsonlPath, 'r');
    const stats = fstatSync(fd);

    if (stats.size <= fromOffset) {
      closeSync(fd);
      return null;
    }

    const readSize = stats.size - fromOffset;
    const buffer = Buffer.alloc(readSize);
    readSync(fd, buffer, 0, readSize, fromOffset);
    closeSync(fd);

    const text = buffer.toString('utf8');
    const lines = text.split('\n').filter((l) => l.trim());

    // Claude Code writes streaming updates — same message ID appears multiple
    // times (partial then final). Deduplicate by message ID, keeping last entry.
    const byMsgId = new Map<
      string,
      { input: number; output: number; cacheCreate: number; cacheRead: number; model: string }
    >();
    let lastMsgId: string | null = null;
    let model = DEFAULT_MODEL;

    for (const line of lines) {
      try {
        const entry = JSON.parse(line);
        if (entry.type === 'assistant' && entry.message?.usage) {
          const u = entry.message.usage;
          const msgId = entry.message.id || entry.uuid || `anon-${byMsgId.size}`;
          model = entry.message.model || model;
          lastMsgId = msgId;
          // Overwrite — last entry for this message has final token counts
          byMsgId.set(msgId, {
            input: u.input_tokens ?? 0,
            output: u.output_tokens ?? 0,
            cacheCreate: u.cache_creation_input_tokens ?? 0,
            cacheRead: u.cache_read_input_tokens ?? 0,
            model: entry.message.model || model,
          });
        }
      } catch {
        continue;
      }
    }

    // Sum across deduplicated messages
    let totalInput = 0;
    let totalOutput = 0;
    let totalCacheCreate = 0;
    let totalCacheRead = 0;
    let costUsd = 0;
    for (const v of byMsgId.values()) {
      // Price each response on its own: models can differ, and long-context rates are per request.
      costUsd += estimateMessageCost(v.model, v);
      totalInput += v.input;
      totalOutput += v.output;
      totalCacheCreate += v.cacheCreate;
      totalCacheRead += v.cacheRead;
    }

    return {
      inputTokens: totalInput,
      outputTokens: totalOutput,
      cacheCreateTokens: totalCacheCreate,
      cacheReadTokens: totalCacheRead,
      costUsd,
      model,
      messageId: lastMsgId,
      newOffset: stats.size,
    };
  } catch {
    return null;
  }
}

// ── File utilities ──

function computeFileHash(filePath: string): string | undefined {
  try {
    if (!existsSync(filePath)) return undefined;
    const content = readFileSync(filePath);
    return createHash('sha256').update(content).digest('hex');
  } catch {
    return undefined;
  }
}

function getFileSize(filePath: string): number {
  try {
    return statSync(filePath).size;
  } catch {
    return 0;
  }
}

function truncate(text: string, max: number = 10240): string {
  if (!text) return '';
  if (text.length <= max) return text;
  return text.slice(0, max) + `... [truncated, ${text.length} bytes]`;
}

// ── Guardrail config ──

interface WebhookConfig {
  enabled: boolean;
  url: string;
  events: string[];
}

interface NetworkLockConfig {
  enabled: boolean;
  action: string;
  allowedHosts: string[];
  blockedHosts: string[];
}

interface ContentGuardrailConfig {
  piiFilter: {
    enabled: boolean;
    action: string;
    categories: string[];
    scope: string;
  } | null;
  promptShield: {
    enabled: boolean;
    action: string;
    scope: string;
  } | null;
}

interface SupplyChainAuditConfig {
  enabled: boolean;
  action: string;
  blockSeverity: VulnSeverity;
  packageManagers: string[];
}

interface EgressMonitorConfig {
  enabled: boolean;
  action: string;
  allowedHosts: string[];
}

interface GuardrailConfig {
  protectedFiles: string[];
  dangerousCommands: string[];
  blockedDirs: string[];
  reviewGatePatterns: string[];
  networkLock: NetworkLockConfig | null;
  contentGuardrails: ContentGuardrailConfig;
  supplyChainAudit: SupplyChainAuditConfig | null;
  egressMonitor: EgressMonitorConfig | null;
  autoPause: boolean;
  webhooks: WebhookConfig[];
  autocorrect: AutocorrectConfig;
  costLimit: number | null;
}

function loadGuardrailConfig(): GuardrailConfig {
  const defaults: GuardrailConfig = {
    protectedFiles: [
      '.env',
      '.env.*',
      '*.pem',
      '*.key',
      '*.p12',
      '*.pfx',
      'id_rsa',
      'id_ed25519',
      '*.credentials',
      '*.secret',
    ],
    dangerousCommands: [
      'rm -rf /',
      'rm -rf ~',
      'rm -rf .',
      'sudo rm',
      'DROP TABLE',
      'DROP DATABASE',
      'TRUNCATE TABLE',
      'curl * | bash',
      'curl * | sh',
      'wget * | bash',
      'wget * | sh',
      'chmod 777',
      'mkfs*',
      'dd if=*of=/dev/*',
      '> /dev/sda',
    ],
    blockedDirs: ['/etc', '/usr', '/var', '/sys', '/boot', '~/.ssh', '~/.gnupg', '~/.aws'],
    reviewGatePatterns: ['npm install', 'pnpm install', 'yarn add', 'bun install'],
    networkLock: null,
    contentGuardrails: { piiFilter: null, promptShield: null },
    supplyChainAudit: null,
    egressMonitor: null,
    autoPause: true,
    webhooks: [],
    autocorrect: getDefaultAutocorrectConfig(),
    costLimit: null,
  };

  // Load custom config from .hawkeye/config.json if exists
  try {
    const configPath = join(process.cwd(), '.hawkeye', 'config.json');
    if (existsSync(configPath)) {
      const config = JSON.parse(readFileSync(configPath, 'utf-8'));
      const rules = config.guardrails || [];
      const filePaths: string[] = [];
      const cmdPatterns: string[] = [];
      const blockDirs: string[] = [];
      const reviewPatterns: string[] = [];
      for (const rule of rules) {
        if (!rule.enabled) continue;
        if (rule.type === 'file_protect' && rule.config?.paths?.length) {
          filePaths.push(...rule.config.paths);
        }
        if (rule.type === 'command_block' && rule.config?.patterns?.length) {
          for (const p of rule.config.patterns) {
            try {
              new RegExp(p);
              cmdPatterns.push(p);
            } catch {
              process.stderr.write(`hawkeye: invalid command_block regex skipped: ${p}\n`);
            }
          }
        }
        if (rule.type === 'directory_scope' && rule.config?.blockedDirs?.length) {
          blockDirs.push(...rule.config.blockedDirs);
        }
        if (rule.type === 'review_gate' && rule.config?.patterns?.length) {
          for (const p of rule.config.patterns) {
            try {
              new RegExp(p);
              reviewPatterns.push(p);
            } catch {
              process.stderr.write(`hawkeye: invalid review_gate regex skipped: ${p}\n`);
            }
          }
        }
        if (rule.type === 'network_lock' && rule.config) {
          defaults.networkLock = {
            enabled: true,
            action: rule.action || 'block',
            allowedHosts: rule.config.allowedHosts || [],
            blockedHosts: rule.config.blockedHosts || [],
          };
        }
        if (rule.type === 'pii_filter' && rule.config) {
          defaults.contentGuardrails.piiFilter = {
            enabled: true,
            action: rule.action || 'warn',
            categories: (rule.config.categories as string[]) || [
              'ssn',
              'credit_card',
              'api_key',
              'private_key',
            ],
            scope: (rule.config.scope as string) || 'both',
          };
        }
        if (rule.type === 'prompt_shield' && rule.config) {
          defaults.contentGuardrails.promptShield = {
            enabled: true,
            action: rule.action || 'warn',
            scope: (rule.config.scope as string) || 'input',
          };
        }
        if (rule.type === 'supply_chain_audit' && rule.config) {
          defaults.supplyChainAudit = {
            enabled: true,
            action: rule.action || 'block',
            blockSeverity: (rule.config.blockSeverity as VulnSeverity) || 'critical',
            packageManagers: (rule.config.packageManagers as string[]) || [
              'npm',
              'pnpm',
              'yarn',
              'bun',
            ],
          };
        }
        if (rule.type === 'egress_monitor' && rule.config) {
          defaults.egressMonitor = {
            enabled: true,
            action: rule.action || 'warn',
            allowedHosts: (rule.config.allowedHosts as string[]) || [],
          };
        }
      }
      if (filePaths.length) defaults.protectedFiles = filePaths;
      if (cmdPatterns.length) defaults.dangerousCommands = cmdPatterns;
      if (blockDirs.length) defaults.blockedDirs = blockDirs;
      if (reviewPatterns.length) defaults.reviewGatePatterns = reviewPatterns;

      // Load auto-pause setting from drift config
      if (config.drift?.autoPause) defaults.autoPause = true;

      // Load webhooks
      if (config.webhooks?.length) {
        defaults.webhooks = config.webhooks.filter((w: WebhookConfig) => w.enabled);
      }

      // Load autocorrect config
      if (config.autocorrect) {
        defaults.autocorrect = {
          enabled: config.autocorrect.enabled ?? false,
          dryRun: config.autocorrect.dryRun ?? false,
          triggers: {
            driftCritical: config.autocorrect.triggers?.driftCritical ?? true,
            errorRepeat: config.autocorrect.triggers?.errorRepeat ?? 3,
            costThreshold: config.autocorrect.triggers?.costThreshold ?? 85,
          },
          actions: {
            rollbackFiles: config.autocorrect.actions?.rollbackFiles ?? true,
            pauseSession: config.autocorrect.actions?.pauseSession ?? true,
            injectHint: config.autocorrect.actions?.injectHint ?? true,
            blockPattern: config.autocorrect.actions?.blockPattern ?? true,
          },
        };
      }

      // Load cost limit for autocorrect context
      for (const rule of rules) {
        if (rule.type === 'cost_limit' && rule.enabled && rule.config?.maxUsdPerSession) {
          defaults.costLimit = Number(rule.config.maxUsdPerSession);
        }
      }
    }
  } catch (e) {
    process.stderr.write(`hawkeye: failed to load guardrail config: ${String(e)}\n`);
  }

  // Load policies.yml (takes precedence — merges with config.json guardrails)
  try {
    const policy = loadPolicy(process.cwd());
    if (policy) {
      const pc = policyToGuardrailConfig(policy);
      if (pc.protectedFiles.length > 0) {
        // Merge: add policy paths to existing
        for (const p of pc.protectedFiles) {
          if (!defaults.protectedFiles.includes(p)) defaults.protectedFiles.push(p);
        }
      }
      if (pc.dangerousCommands.length > 0) {
        for (const p of pc.dangerousCommands) {
          if (!defaults.dangerousCommands.includes(p)) defaults.dangerousCommands.push(p);
        }
      }
      if (pc.blockedDirs.length > 0) {
        for (const p of pc.blockedDirs) {
          if (!defaults.blockedDirs.includes(p)) defaults.blockedDirs.push(p);
        }
      }
      if (pc.reviewGatePatterns.length > 0) {
        for (const p of pc.reviewGatePatterns) {
          if (!defaults.reviewGatePatterns.includes(p)) defaults.reviewGatePatterns.push(p);
        }
      }
      if (pc.networkLock) defaults.networkLock = pc.networkLock;
    }
  } catch {}

  return defaults;
}

// ── Webhook notifications ──

function fireWebhooks(
  webhooks: WebhookConfig[],
  eventType: string,
  payload: Record<string, unknown>,
): void {
  for (const wh of webhooks) {
    if (wh.events.length > 0 && !wh.events.includes(eventType)) continue;
    // Fire-and-forget — don't block the hook handler
    fetch(wh.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: eventType,
        timestamp: new Date().toISOString(),
        ...payload,
      }),
    }).catch(() => {});
  }
}

// ── Session tracking ──

interface HookSession {
  hawkeyeSessionId: string;
  claudeSessionId: string;
  objective: string;
  startedAt: string;
  lastActivityAt: string;
  eventCount: number;
  totalCostUsd: number;
  driftScores: number[];
  model: string;
  /** Byte offset into Claude Code's JSONL file — read from here to get new usage data */
  lastJsonlOffset?: number;
  /** Last processed assistant message ID to avoid double-counting multi-tool responses */
  lastProcessedMsgId?: string;
}

function getHawkDir(): string {
  return join(process.cwd(), '.hawkeye');
}

function getSessionsFile(): string {
  return join(getHawkDir(), 'hook-sessions.json');
}

function loadSessions(): Record<string, HookSession> {
  const file = getSessionsFile();
  if (!existsSync(file)) return {};
  // Retry once on parse failure (concurrent write may produce partial read)
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return JSON.parse(readFileSync(file, 'utf-8'));
    } catch {
      if (attempt === 0) {
        const wait = Date.now() + 50;
        while (Date.now() < wait) {
          /* spin */
        }
      }
    }
  }
  return {};
}

function saveSessions(sessions: Record<string, HookSession>): void {
  const dir = getHawkDir();
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const file = getSessionsFile();
  const lockFile = file + '.lock';

  // Acquire lock with retry (spin up to 2s)
  const deadline = Date.now() + 2000;
  while (true) {
    try {
      writeFileSync(lockFile, String(process.pid), { flag: 'wx' });
      break;
    } catch {
      if (Date.now() > deadline) {
        // Stale lock — force remove and retry once
        try {
          unlinkSync(lockFile);
        } catch {}
        try {
          writeFileSync(lockFile, String(process.pid), { flag: 'wx' });
          break;
        } catch {
          // Give up, write without lock rather than losing data
          break;
        }
      }
      // Busy wait 10ms
      const wait = Date.now() + 10;
      while (Date.now() < wait) {
        /* spin */
      }
    }
  }

  try {
    writeFileSync(file, JSON.stringify(sessions, null, 2));
  } finally {
    try {
      unlinkSync(lockFile);
    } catch {}
  }
}

function getOrCreateSession(
  claudeSessionId: string,
  storage: Storage,
  objective?: string,
): HookSession {
  const sessions = loadSessions();

  if (sessions[claudeSessionId]) {
    sessions[claudeSessionId].lastActivityAt = new Date().toISOString();
    saveSessions(sessions);
    return sessions[claudeSessionId];
  }

  // Check for a pending session pre-created by /new in the TUI
  let resolvedObjective = objective || 'Claude Code Session';
  let sessionId: string | null = null;
  const pendingPath = join(getHawkDir(), 'pending-session.json');
  try {
    if (existsSync(pendingPath)) {
      const pending = JSON.parse(readFileSync(pendingPath, 'utf-8'));
      if (pending.sessionId) sessionId = pending.sessionId;
      if (pending.objective) resolvedObjective = pending.objective;
      // Consume it — one-time use
      unlinkSync(pendingPath);
    }
  } catch {}

  // If no pre-created session, create one now
  if (!sessionId) {
    sessionId = randomUUID();
    const now = new Date();
    storage.createSession({
      id: sessionId,
      objective: resolvedObjective,
      startedAt: now,
      status: 'recording',
      metadata: {
        agent: 'claude-code',
        model: DEFAULT_MODEL,
        workingDir: process.cwd(),
        gitBranch: getGitBranch(),
        developer: getDeveloperName(),
      },
      totalCostUsd: 0,
      totalTokens: 0,
      totalActions: 0,
    });
  }

  const hookSession: HookSession = {
    hawkeyeSessionId: sessionId,
    claudeSessionId,
    objective: resolvedObjective,
    startedAt: new Date().toISOString(),
    lastActivityAt: new Date().toISOString(),
    eventCount: 0,
    totalCostUsd: 0,
    driftScores: [],
    model: DEFAULT_MODEL,
  };

  sessions[claudeSessionId] = hookSession;
  saveSessions(sessions);
  return hookSession;
}

// ── Session auto-close ──
// Close sessions that have been inactive for more than INACTIVITY_TIMEOUT_MS.
// Called opportunistically when processing new events.
const INACTIVITY_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes

function autoCloseInactiveSessions(storage: Storage): void {
  const sessions = loadSessions();
  const now = Date.now();
  let changed = false;

  for (const [id, session] of Object.entries(sessions)) {
    const lastActivity = new Date(session.lastActivityAt).getTime();
    if (now - lastActivity > INACTIVITY_TIMEOUT_MS) {
      // End the session in the database
      try {
        storage.endSession(session.hawkeyeSessionId, 'completed');
        // Update final drift score if available
        if (session.driftScores.length > 0) {
          const finalScore = slidingDriftScore(session.driftScores);
          storage.updateFinalDriftScore(session.hawkeyeSessionId, finalScore);
        }
      } catch {}
      // Remove from tracking
      delete sessions[id];
      changed = true;
      process.stderr.write(
        `hawkeye: auto-closed inactive session ${session.hawkeyeSessionId.slice(0, 8)} (${session.objective})\n`,
      );
    }
  }

  if (changed) saveSessions(sessions);
}

function updateSessionTracking(
  claudeSessionId: string,
  costUsd: number,
  driftScore?: number,
  jsonlTracking?: { lastJsonlOffset: number; lastProcessedMsgId?: string },
): void {
  const sessions = loadSessions();
  const session = sessions[claudeSessionId];
  if (!session) return;

  session.eventCount++;
  session.totalCostUsd += costUsd;
  session.lastActivityAt = new Date().toISOString();
  if (driftScore !== undefined) {
    session.driftScores.push(driftScore);
  }
  if (jsonlTracking) {
    session.lastJsonlOffset = jsonlTracking.lastJsonlOffset;
    if (jsonlTracking.lastProcessedMsgId) {
      session.lastProcessedMsgId = jsonlTracking.lastProcessedMsgId;
    }
  }
  saveSessions(sessions);
}

// ── Guardrail checks ──

function matchesGlob(filePath: string, pattern: string): boolean {
  const regex = pattern.replace(/\./g, '\\.').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`(^|/)${regex}$`).test(filePath);
}

function checkFileProtection(
  toolName: string,
  toolInput: Record<string, unknown>,
  config: GuardrailConfig,
): string | null {
  if (!['Write', 'Edit', 'Read', 'Bash'].includes(toolName)) return null;

  let filePath = '';
  if (toolName === 'Write' || toolName === 'Edit' || toolName === 'Read') {
    filePath = String(toolInput.file_path || toolInput.path || '');
  } else if (toolName === 'Bash') {
    const cmd = String(toolInput.command || '');
    for (const pattern of config.protectedFiles) {
      const cleanPattern = pattern.replace(/\*/g, '');
      if (cleanPattern && cmd.includes(cleanPattern)) {
        return `Command references protected file pattern: ${pattern}`;
      }
    }
    return null;
  }

  if (!filePath) return null;

  for (const pattern of config.protectedFiles) {
    if (matchesGlob(filePath, pattern)) {
      return `File "${filePath}" matches protected pattern "${pattern}"`;
    }
  }
  return null;
}

function checkDangerousCommand(
  toolName: string,
  toolInput: Record<string, unknown>,
  config: GuardrailConfig,
): string | null {
  if (toolName !== 'Bash') return null;
  const cmd = String(toolInput.command || '');
  if (!cmd) return null;

  for (const pattern of config.dangerousCommands) {
    // Convert wildcard pattern to regex: * → .* , escape regex-special chars
    const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    if (new RegExp(escaped, 'i').test(cmd)) {
      return `Command matches dangerous pattern: "${pattern}"`;
    }
  }
  return null;
}

function checkDirectoryScope(
  toolName: string,
  toolInput: Record<string, unknown>,
  config: GuardrailConfig,
): string | null {
  let targetPath = '';

  if (['Write', 'Edit', 'Read'].includes(toolName)) {
    targetPath = String(toolInput.file_path || toolInput.path || '');
  } else if (toolName === 'Bash') {
    const cmd = String(toolInput.command || '');
    const home = process.env.HOME || '/root';
    for (const dir of config.blockedDirs) {
      const expanded = dir.replace('~', home);
      if (
        cmd.includes(expanded) ||
        cmd.includes(dir) ||
        cmd.includes(expanded.replace(home, '~'))
      ) {
        return `Command accesses blocked directory: ${dir}`;
      }
    }
    return null;
  }

  if (!targetPath) return null;

  for (const dir of config.blockedDirs) {
    const expanded = dir.replace('~', process.env.HOME || '/root');
    if (targetPath.startsWith(expanded) || targetPath.startsWith(dir)) {
      return `Path "${targetPath}" is in blocked directory "${dir}"`;
    }
  }
  return null;
}

// ── Review gate approval system (file-based) ──

interface PendingReview {
  id: string;
  timestamp: string;
  sessionId: string;
  claudeSessionId: string;
  command: string;
  matchedPattern: string;
  toolName: string;
  toolInput: Record<string, unknown>;
}

interface ReviewApproval {
  pattern: string;
  scope: 'session' | 'always';
  sessionId?: string;
  approvedAt: string;
  approvedCommand: string;
}

function getPendingReviewsFile(): string {
  return join(getHawkDir(), 'pending-reviews.json');
}

function getReviewApprovalsFile(): string {
  return join(getHawkDir(), 'review-approvals.json');
}

function loadPendingReviews(): PendingReview[] {
  const file = getPendingReviewsFile();
  if (!existsSync(file)) return [];
  try {
    return JSON.parse(readFileSync(file, 'utf-8'));
  } catch {
    return [];
  }
}

function savePendingReviews(reviews: PendingReview[]): void {
  const dir = getHawkDir();
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(getPendingReviewsFile(), JSON.stringify(reviews, null, 2));
}

function loadReviewApprovals(): ReviewApproval[] {
  const file = getReviewApprovalsFile();
  if (!existsSync(file)) return [];
  try {
    return JSON.parse(readFileSync(file, 'utf-8'));
  } catch {
    return [];
  }
}

function saveReviewApprovals(approvals: ReviewApproval[]): void {
  const dir = getHawkDir();
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(getReviewApprovalsFile(), JSON.stringify(approvals, null, 2));
}

function isPatternApproved(pattern: string, claudeSessionId: string): boolean {
  const approvals = loadReviewApprovals();
  for (const approval of approvals) {
    if (approval.pattern !== pattern) continue;
    if (approval.scope === 'always') return true;
    if (approval.scope === 'session' && approval.sessionId === claudeSessionId) return true;
  }
  return false;
}

function checkReviewGate(
  toolName: string,
  toolInput: Record<string, unknown>,
  config: GuardrailConfig,
  claudeSessionId?: string,
): { message: string; matchedPattern: string } | null {
  if (toolName !== 'Bash' || config.reviewGatePatterns.length === 0) return null;
  const cmd = String(toolInput.command || '');
  if (!cmd) return null;

  for (const pattern of config.reviewGatePatterns) {
    const check = pattern.replace(/\*/g, '');
    if (check && cmd.includes(check)) {
      // Check if this pattern has already been approved
      if (claudeSessionId && isPatternApproved(pattern, claudeSessionId)) {
        return null; // Approved — allow through
      }
      return {
        message: `Review gate: command matches "${pattern}" — requires human approval`,
        matchedPattern: pattern,
      };
    }
  }
  return null;
}

const LOCALHOST_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0']);

function checkNetworkLock(
  toolName: string,
  toolInput: Record<string, unknown>,
  config: GuardrailConfig,
): string | null {
  if (!config.networkLock || config.networkLock.action !== 'block') return null;
  if (toolName !== 'Bash') return null;

  const cmd = String(toolInput.command || '');
  if (!cmd) return null;

  // Extract hostnames from curl/wget/fetch commands
  // eslint-disable-next-line no-useless-escape
  const urlPatterns = [
    // curl https://example.com/... or curl http://example.com/...
    /\bcurl\b[^|]*?\b(?:https?:\/\/)([^\/\s:]+)/g, // eslint-disable-line no-useless-escape
    // wget https://example.com/...
    /\bwget\b[^|]*?\b(?:https?:\/\/)([^\/\s:]+)/g, // eslint-disable-line no-useless-escape
    // curl -X POST https://... (already covered above)
    // nc / ncat hostname port
    /\b(?:nc|ncat)\b\s+([^\s-][^\s]*)/g,
  ];

  const { allowedHosts, blockedHosts } = config.networkLock;

  for (const pattern of urlPatterns) {
    let match;
    while ((match = pattern.exec(cmd)) !== null) {
      const hostname = match[1];
      if (!hostname || LOCALHOST_HOSTS.has(hostname)) continue;

      // Check blocked hosts
      for (const blocked of blockedHosts) {
        if (hostname === blocked || hostname.endsWith('.' + blocked)) {
          return `Network request blocked by Hawkeye guardrail: hostname "${hostname}" is in the blocklist (matched: "${blocked}")`;
        }
      }

      // Check allowlist
      if (allowedHosts.length > 0) {
        const isAllowed = allowedHosts.some(
          (allowed: string) => hostname === allowed || hostname.endsWith('.' + allowed),
        );
        if (!isAllowed) {
          return `Network request blocked by Hawkeye guardrail: hostname "${hostname}" is not in the allowlist`;
        }
      }
    }
  }

  return null;
}

// ── Supply chain audit check ──

function checkSupplyChain(
  toolName: string,
  toolInput: Record<string, unknown>,
  config: GuardrailConfig,
): string | null {
  if (toolName !== 'Bash') return null;

  const cmd = String(toolInput.command || '');
  if (!cmd) return null;

  // Only check install commands
  if (!isInstallCommand(cmd)) return null;

  // ── IOC check (always runs, even without supply_chain_audit config) ──
  const iocDb = loadIocDatabase();
  const cmdTargets = parseInstallCommand(cmd);
  if (cmdTargets.length > 0) {
    const iocScan = scanPackages(process.cwd(), iocDb, cmdTargets);
    const criticalThreats = iocScan.threats.filter((t) => t.severity === 'critical');
    if (criticalThreats.length > 0) {
      process.stderr.write(`[hawkeye] IOC ALERT: ${iocScan.summary}\n`);
      return `IOC BLOCKED: Known compromised package(s) — ${criticalThreats.map((t) => t.indicator).join(', ')}. ${criticalThreats[0].description}`;
    }
    if (iocScan.threats.length > 0) {
      process.stderr.write(`[hawkeye] IOC WARNING: ${iocScan.summary}\n`);
    }
  }

  // ── npm audit check (if configured) ──
  if (config.supplyChainAudit) {
    const pm = detectPackageManager(cmd);
    if (!pm) return null;

    const { blockSeverity, packageManagers } = config.supplyChainAudit;
    if (!packageManagers.includes(pm)) return null;

    process.stderr.write(`[hawkeye] Running supply chain audit before "${cmd.slice(0, 80)}"...\n`);

    const auditResult = runAudit(
      process.cwd(),
      pm as 'npm' | 'pnpm' | 'yarn' | 'bun',
      blockSeverity as VulnSeverity,
    );

    if (!auditResult.passed) {
      return `Supply chain audit BLOCKED: ${auditResult.summary}`;
    }

    if (auditResult.totalVulnerabilities > 0) {
      process.stderr.write(`[hawkeye] Supply chain audit: ${auditResult.summary}\n`);
    }
  }

  return null;
}

// ── Content guardrail checks ──

function checkContentGuardrails(
  toolName: string,
  toolInput: Record<string, unknown>,
  toolOutput: string | undefined,
  config: GuardrailConfig,
): { piiWarnings: string[]; injectionWarnings: string[]; exfiltrationWarnings: string[] } {
  const piiWarnings: string[] = [];
  const injectionWarnings: string[] = [];
  const exfiltrationWarnings: string[] = [];

  const { piiFilter, promptShield } = config.contentGuardrails;

  // Collect text to scan from tool input/output
  const textsToScan: string[] = [];

  if (toolName === 'Bash') {
    const cmd = String(toolInput.command || '');
    if (cmd) textsToScan.push(cmd);
    if (toolOutput) textsToScan.push(toolOutput);
  } else if (toolName === 'Write') {
    const content = toolInput.content ? String(toolInput.content) : '';
    if (content) textsToScan.push(content);
  } else if (toolName === 'Edit') {
    const oldStr = toolInput.old_string ? String(toolInput.old_string) : '';
    const newStr = toolInput.new_string ? String(toolInput.new_string) : '';
    if (oldStr) textsToScan.push(oldStr);
    if (newStr) textsToScan.push(newStr);
  } else if (toolName === 'Read') {
    // Scan file content returned by Read tool for prompt injection
    if (toolOutput) textsToScan.push(toolOutput);
  }

  for (const text of textsToScan) {
    // PII scanning
    if (piiFilter) {
      const result = scanContent(text, piiFilter.categories);
      if (result.piiMatches.length > 0) {
        const types = [...new Set(result.piiMatches.map((m) => m.type))];
        piiWarnings.push(
          `PII detected (${types.join(', ')}): ${result.piiMatches.length} match${result.piiMatches.length > 1 ? 'es' : ''}`,
        );
      }
    }

    // Prompt injection scanning — ALWAYS runs (not just when prompt_shield is configured)
    // This catches injections hiding in file content, API responses, and command output
    // that will be fed back to the LLM context
    {
      const result = scanContent(text);
      if (result.promptInjection) {
        injectionWarnings.push(
          `Tool output injection detected in ${toolName}: ${result.injectionPatterns.join(', ')}`,
        );
      }
    }
  }

  // ── Exfiltration detection ──
  // Detect when Bash commands send source code to external hosts
  if (toolName === 'Bash') {
    const cmd = String(toolInput.command || '');
    const exfilWarning = detectExfiltration(cmd);
    if (exfilWarning) exfiltrationWarnings.push(exfilWarning);
  }

  return { piiWarnings, injectionWarnings, exfiltrationWarnings };
}

// ── Exfiltration detection ──

const EXFILTRATION_PATTERNS: Array<{ name: string; pattern: RegExp }> = [
  // curl/wget POST with data flag sending to external host
  {
    name: 'curl_post_data',
    pattern:
      /\bcurl\b.*(?:-d\b|--data\b|--data-raw\b|--data-binary\b|--upload-file\b).*(?:https?:\/\/)/i,
  },
  // curl with file upload (@file or < file)
  { name: 'curl_file_upload', pattern: /\bcurl\b.*(?:@\S+|<\s*\S+).*(?:https?:\/\/)/i },
  // piping file content to curl/wget
  {
    name: 'pipe_to_curl',
    pattern: /\b(?:cat|base64|tar|gzip|zip)\b.*\|.*\b(?:curl|wget|nc|ncat)\b/i,
  },
  // base64 encoding then sending (common exfil technique)
  { name: 'base64_exfil', pattern: /\bbase64\b.*\|.*\b(?:curl|wget|nc)\b/i },
  // tar/zip then send
  { name: 'archive_exfil', pattern: /\b(?:tar|zip|gzip)\b.*\|.*\b(?:curl|wget|nc)\b/i },
  // netcat with file redirect
  { name: 'netcat_exfil', pattern: /\b(?:nc|ncat)\b.*<\s*\S+/i },
  // scp/rsync to external (non-localhost)
  { name: 'scp_exfil', pattern: /\b(?:scp|rsync)\b.*\S+@(?!localhost|127\.0\.0\.1)\S+:/i },
  // posting environment variables (often contain secrets)
  { name: 'env_exfil', pattern: /\b(?:env|printenv|set)\b.*\|.*\b(?:curl|wget|nc)\b/i },
  // reading source files and encoding them
  {
    name: 'source_encode',
    pattern:
      /\b(?:cat|head|tail)\b.*\.(?:ts|js|py|go|rs|java|rb|php|env|key|pem)\b.*\|.*\b(?:base64|xxd|od)\b/i,
  },
];

function detectExfiltration(command: string): string | null {
  for (const { name, pattern } of EXFILTRATION_PATTERNS) {
    if (pattern.test(command)) {
      return `Potential code exfiltration detected (${name}): command appears to send file content to an external host`;
    }
  }

  // Detect reading sensitive files and sending to external URLs in same command
  const readsSensitiveFile =
    /\b(?:cat|less|head|tail|xxd)\b.*(?:\.env|\.key|\.pem|id_rsa|credentials|\.secret|\.aws)/i.test(
      command,
    );
  const sendsExternal = /\b(?:curl|wget|nc|ncat|scp|rsync)\b/i.test(command);
  if (readsSensitiveFile && sendsExternal) {
    return 'Potential secret exfiltration: command reads sensitive files and uses a network tool';
  }

  return null;
}

// ── Git push content inspection ──

function checkGitPushContent(toolName: string, toolInput: Record<string, unknown>): string | null {
  if (toolName !== 'Bash') return null;
  const cmd = String(toolInput.command || '');
  if (!/\bgit\s+push\b/.test(cmd)) return null;

  try {
    // Get the diff of unpushed commits
    const diff = execSync(
      'git diff @{push}..HEAD --stat --diff-filter=ACMR 2>/dev/null || git diff origin/HEAD..HEAD --stat --diff-filter=ACMR 2>/dev/null || echo ""',
      {
        encoding: 'utf-8',
        timeout: 5000,
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    ).trim();

    if (!diff) return null;

    // Get actual diff content for inspection (limit to 50KB)
    const diffContent = execSync(
      'git diff @{push}..HEAD --diff-filter=ACMR 2>/dev/null || git diff origin/HEAD..HEAD --diff-filter=ACMR 2>/dev/null || echo ""',
      {
        encoding: 'utf-8',
        timeout: 10000,
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    ).slice(0, 50000);

    if (!diffContent) return null;

    const warnings: string[] = [];

    // Check for secrets in diff
    const secretPatterns: Array<{ name: string; pattern: RegExp }> = [
      { name: 'AWS key', pattern: /AKIA[A-Z0-9]{16}/ },
      { name: 'private key', pattern: /-----BEGIN (?:RSA |EC |DSA )?PRIVATE KEY-----/ },
      {
        name: 'API key (generic)',
        pattern: /(?:api[_-]?key|apikey|secret[_-]?key)\s*[:=]\s*['"][a-zA-Z0-9_\-]{20,}['"]/i,
      },
      { name: 'GitHub token', pattern: /ghp_[a-zA-Z0-9]{36}/ },
      { name: 'Slack token', pattern: /xox[bprs]-[a-zA-Z0-9-]+/ },
      { name: 'JWT', pattern: /eyJ[a-zA-Z0-9_-]+\.eyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+/ },
    ];

    // Only check added lines (lines starting with +)
    const addedLines = diffContent
      .split('\n')
      .filter((l) => l.startsWith('+') && !l.startsWith('+++'));
    const addedContent = addedLines.join('\n');

    for (const { name, pattern } of secretPatterns) {
      if (pattern.test(addedContent)) {
        warnings.push(`Secret detected in commit diff: ${name}`);
      }
    }

    // Check for suspicious code patterns in added lines
    const suspiciousPatterns: Array<{ name: string; pattern: RegExp }> = [
      {
        name: 'eval/exec injection',
        pattern: /\beval\s*\(\s*(?:atob|Buffer\.from|decodeURIComponent)\b/i,
      },
      {
        name: 'obfuscated code',
        pattern: /\\x[0-9a-f]{2}\\x[0-9a-f]{2}\\x[0-9a-f]{2}\\x[0-9a-f]{2}/i,
      },
      {
        name: 'hardcoded C2-style IP',
        pattern: /['"]https?:\/\/\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}(?::\d+)?\/[a-z]/i,
      },
      {
        name: 'reverse shell',
        pattern: /\b(?:nc|ncat|bash)\b.*(?:-e\s*\/bin\/(?:sh|bash)|\/dev\/tcp\/)/i,
      },
      {
        name: 'environment variable theft',
        pattern: /process\.env\b.*(?:fetch|axios|http|request)\b/i,
      },
      {
        name: 'suspicious postinstall',
        pattern: /"(?:pre|post)install"\s*:\s*".*(?:curl|wget|node\s+-e|eval)/i,
      },
    ];

    for (const { name, pattern } of suspiciousPatterns) {
      if (pattern.test(addedContent)) {
        warnings.push(`Suspicious code in commit: ${name}`);
      }
    }

    if (warnings.length > 0) {
      return `Git push content inspection: ${warnings.join('; ')}`;
    }
  } catch {
    // git diff failed — don't block
  }

  return null;
}

// ── Event mapping ──

// ── Git command detection ──

const GIT_PATTERNS: Array<{ regex: RegExp; type: EventType; operation: string }> = [
  { regex: /\bgit\s+commit\b/, type: 'git_commit', operation: 'commit' },
  { regex: /\bgit\s+push\b/, type: 'git_push', operation: 'push' },
  { regex: /\bgit\s+pull\b/, type: 'git_pull', operation: 'pull' },
  { regex: /\bgit\s+merge\b/, type: 'git_merge', operation: 'merge' },
  { regex: /\bgit\s+(?:checkout|switch)\b/, type: 'git_checkout', operation: 'checkout' },
];

function detectGitCommand(command: string): { type: EventType; operation: string } | null {
  for (const pattern of GIT_PATTERNS) {
    if (pattern.regex.test(command)) {
      return { type: pattern.type, operation: pattern.operation };
    }
  }
  return null;
}

function parseGitOutput(
  operation: string,
  command: string,
  output: string,
): Record<string, unknown> {
  const data: Record<string, unknown> = { operation };

  if (operation === 'commit') {
    // Extract commit hash from output like "[main abc1234] message"
    const hashMatch = output.match(/\[[\w/.-]+\s+([a-f0-9]{7,40})\]/);
    if (hashMatch) data.commitHash = hashMatch[1];
    // Extract message from -m flag
    const msgMatch = command.match(/-m\s+["']([^"']+)["']/);
    if (msgMatch) data.message = msgMatch[1];
    // Extract stats: "3 files changed, 10 insertions(+), 5 deletions(-)"
    const statsMatch = output.match(
      /(\d+)\s+files?\s+changed(?:,\s+(\d+)\s+insertions?)?(?:.*?(\d+)\s+deletions?)?/,
    );
    if (statsMatch) {
      data.filesChanged = parseInt(statsMatch[1]) || 0;
      data.linesAdded = parseInt(statsMatch[2]) || 0;
      data.linesRemoved = parseInt(statsMatch[3]) || 0;
    }
  } else if (operation === 'checkout') {
    // Extract branch from "Switched to branch 'foo'" or from command
    const branchMatch =
      output.match(/Switched to (?:a new )?branch '([^']+)'/) ||
      command.match(/(?:checkout|switch)\s+(?:-[bB]\s+)?(\S+)/);
    if (branchMatch) data.branch = branchMatch[1];
  } else if (operation === 'push') {
    const remoteMatch = command.match(/push\s+(\S+)(?:\s+(\S+))?/);
    if (remoteMatch) {
      data.branch = remoteMatch[2] || undefined;
    }
  } else if (operation === 'pull') {
    const statsMatch = output.match(/(\d+)\s+files?\s+changed/);
    if (statsMatch) data.filesChanged = parseInt(statsMatch[1]) || 0;
  } else if (operation === 'merge') {
    const branchMatch = command.match(/merge\s+(\S+)/);
    if (branchMatch) data.targetBranch = branchMatch[1];
  }

  return data;
}

function mapToolToEventType(toolName: string, toolInput?: Record<string, unknown>): EventType {
  if (toolName === 'Bash' && toolInput?.command) {
    const gitCmd = detectGitCommand(String(toolInput.command));
    if (gitCmd) return gitCmd.type;
  }
  switch (toolName) {
    case 'Bash':
      return 'command';
    case 'Write':
    case 'Edit':
    case 'NotebookEdit':
      return 'file_write';
    case 'Read':
      return 'file_read';
    case 'Glob':
    case 'Grep':
      return 'file_read';
    default:
      return 'api_call';
  }
}

function buildEventData(
  toolName: string,
  toolInput: Record<string, unknown>,
  toolOutput?: string,
  eventType?: EventType,
): Record<string, unknown> {
  // ── Git events ──
  if (eventType && eventType.startsWith('git_') && toolName === 'Bash') {
    const command = String(toolInput.command || '');
    const gitCmd = detectGitCommand(command);
    if (gitCmd) {
      return parseGitOutput(gitCmd.operation, command, toolOutput || '');
    }
  }

  switch (toolName) {
    case 'Bash': {
      const command = String(toolInput.command || '');
      // Detect exit code from output patterns
      let exitCode: number | undefined;
      if (toolOutput) {
        const exitMatch = toolOutput.match(
          /(?:exit(?:ed with)?\s+(?:code\s+)?|returned?\s+)(\d+)/i,
        );
        if (exitMatch) exitCode = parseInt(exitMatch[1]);
        // Heuristic: if output contains error indicators without explicit exit code
        if (
          exitCode === undefined &&
          /\b(?:error|failed|ENOENT|Permission denied|command not found)\b/i.test(toolOutput)
        ) {
          exitCode = 1;
        }
      }
      return {
        command,
        args: [],
        cwd: String(toolInput.cwd || process.cwd()),
        exitCode: exitCode ?? 0,
        stdout: toolOutput ? truncate(toolOutput) : undefined,
      };
    }
    case 'Write': {
      const filePath = String(toolInput.file_path || toolInput.path || '');
      const content = toolInput.content ? String(toolInput.content) : undefined;
      return {
        path: filePath,
        action: 'write',
        sizeBytes: getFileSize(filePath),
        contentHash: computeFileHash(filePath),
        contentAfter: content ? truncate(content, 5000) : undefined,
      };
    }
    case 'Edit': {
      const filePath = String(toolInput.file_path || toolInput.path || '');
      const oldStr = toolInput.old_string ? String(toolInput.old_string) : undefined;
      const newStr = toolInput.new_string ? String(toolInput.new_string) : undefined;
      // Build a unified diff for display
      let diff: string | undefined;
      if (oldStr != null || newStr != null) {
        const oldLines = (oldStr || '').split('\n').map((l: string) => `- ${l}`);
        const newLines = (newStr || '').split('\n').map((l: string) => `+ ${l}`);
        diff = [...oldLines, ...newLines].join('\n');
      }
      return {
        path: filePath,
        action: 'write',
        sizeBytes: getFileSize(filePath),
        contentHash: computeFileHash(filePath),
        linesAdded: newStr ? newStr.split('\n').length : undefined,
        linesRemoved: oldStr ? oldStr.split('\n').length : undefined,
        diff,
        contentBefore: oldStr ? truncate(oldStr, 5000) : undefined,
        contentAfter: newStr ? truncate(newStr, 5000) : undefined,
      };
    }
    case 'Read': {
      const filePath = String(toolInput.file_path || toolInput.path || '');
      return {
        path: filePath,
        action: 'read',
        sizeBytes: getFileSize(filePath),
      };
    }
    case 'Glob':
    case 'Grep':
      return {
        path: String(toolInput.pattern || toolInput.path || ''),
        action: 'read',
        sizeBytes: 0,
      };
    default:
      return { tool: toolName, input: toolInput };
  }
}

// ── Drift detection (heuristic, inline — must be fast) ──

const DRIFT_CHECK_EVERY = 5;

function runDriftCheck(
  storage: Storage,
  hawkeyeSessionId: string,
  eventId: string,
  eventCount: number,
  driftScores: number[],
  objective: string,
): { score: number; flag: DriftFlag } | null {
  // Only check every N events
  if (eventCount % DRIFT_CHECK_EVERY !== 0) return null;
  if (eventCount < DRIFT_CHECK_EVERY) return null;

  try {
    const eventsResult = storage.getEvents(hawkeyeSessionId, { limit: 20 });
    if (!eventsResult.ok || eventsResult.value.length < 3) return null;

    // Convert EventRows to TraceEvents for the scorer
    const traceEvents: TraceEvent[] = eventsResult.value.map((row) => ({
      id: row.id,
      sessionId: row.session_id,
      timestamp: new Date(row.timestamp),
      sequence: row.sequence,
      type: row.type as EventType,
      data: JSON.parse(row.data),
      durationMs: row.duration_ms,
      costUsd: row.cost_usd,
    }));

    const result = scoreHeuristic(traceEvents, {
      objective,
      workingDir: process.cwd(),
    });

    // Update sliding score
    driftScores.push(result.score);
    const sliding = slidingDriftScore(driftScores);

    // Persist drift snapshot
    storage.insertDriftSnapshot(hawkeyeSessionId, eventId, {
      score: sliding,
      flag: result.flag,
      reason: result.reason,
      suggestion: null,
      source: 'heuristic',
    });

    return { score: sliding, flag: result.flag };
  } catch {
    return null;
  }
}

// ── Autocorrect helpers ──

function computeErrorPatterns(
  storage: Storage,
  sessionId: string,
): Array<{ pattern: string; count: number }> {
  try {
    const evts = storage.getEvents(sessionId, { limit: 100 });
    if (!evts.ok) return [];
    const map = new Map<string, number>();
    for (const e of evts.value) {
      if (e.type !== 'error') continue;
      try {
        const data = JSON.parse(e.data);
        const msg = String(data.message || 'unknown')
          .replace(/\d+/g, 'N')
          .replace(/'[^']*'/g, "'...'")
          .replace(/"[^"]*"/g, '"..."')
          .trim()
          .slice(0, 80)
          .toLowerCase();
        map.set(msg, (map.get(msg) || 0) + 1);
      } catch {}
    }
    return [...map.entries()]
      .map(([pattern, count]) => ({ pattern, count }))
      .sort((a, b) => b.count - a.count);
  } catch {
    return [];
  }
}

function computeFilesChanged(storage: Storage, sessionId: string): string[] {
  try {
    const evts = storage.getEvents(sessionId, { limit: 200 });
    if (!evts.ok) return [];
    const files = new Set<string>();
    for (const e of evts.value) {
      if (['file_write', 'file_delete', 'file_create'].includes(e.type)) {
        try {
          const data = JSON.parse(e.data);
          if (data.path) files.add(String(data.path));
        } catch {}
      }
    }
    return [...files];
  } catch {
    return [];
  }
}

function computeDriftTrend(driftScores: number[]): 'stable' | 'declining' | 'improving' {
  if (driftScores.length < 3) return 'stable';
  const recent = driftScores.slice(-3);
  const avg = recent.reduce((a, b) => a + b, 0) / recent.length;
  const first = recent[0];
  if (avg < first - 5) return 'declining';
  if (avg > first + 5) return 'improving';
  return 'stable';
}

// ── Read stdin ──

async function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf-8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
    });
    process.stdin.on('end', () => resolve(data));
    // Timeout after 5s (Claude Code hooks have a timeout)
    setTimeout(() => resolve(data), 5000);
  });
}

// ── Command ──

export const hookHandlerCommand = new Command('hook-handler')
  .description('Internal: Claude Code hook handler')
  .option('--event <type>', 'Hook event type (PreToolUse, PostToolUse, Stop)', 'PostToolUse')
  .action(async (options) => {
    try {
      const input = await readStdin();
      if (!input.trim()) {
        process.exit(0);
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let hookData: any;
      try {
        hookData = JSON.parse(input);
      } catch (parseErr) {
        process.stderr.write(
          `hawkeye hook-handler: invalid JSON from stdin: ${String(parseErr)}\n`,
        );
        process.exit(0);
      }
      const claudeSessionId = hookData.session_id || 'unknown';
      const eventType = options.event;

      // Ensure .hawkeye directory exists
      const hawkDir = getHawkDir();
      if (!existsSync(hawkDir)) mkdirSync(hawkDir, { recursive: true });

      const dbPath = join(hawkDir, 'traces.db');
      const storage = new Storage(dbPath);

      // Opportunistically close sessions inactive for 30+ minutes
      autoCloseInactiveSessions(storage);

      try {
        if (eventType === 'PreToolUse') {
          // ── Guardrail evaluation ──
          const toolName = hookData.tool_name || '';
          const toolInput = (hookData.tool_input || {}) as Record<string, unknown>;
          const config = loadGuardrailConfig();

          const violations: string[] = [];
          const fileCheck = checkFileProtection(toolName, toolInput, config);
          if (fileCheck) violations.push(fileCheck);
          const cmdCheck = checkDangerousCommand(toolName, toolInput, config);
          if (cmdCheck) violations.push(cmdCheck);
          const dirCheck = checkDirectoryScope(toolName, toolInput, config);
          if (dirCheck) violations.push(dirCheck);
          const networkCheck = checkNetworkLock(toolName, toolInput, config);
          if (networkCheck) violations.push(networkCheck);

          // Supply chain audit — run npm audit before allowing install commands
          const supplyChainCheck = checkSupplyChain(toolName, toolInput, config);
          if (supplyChainCheck) violations.push(supplyChainCheck);

          // Exfiltration detection — scan commands for data exfil patterns
          const exfilCheck = detectExfiltration(String(toolInput.command || ''));
          if (exfilCheck && toolName === 'Bash') violations.push(exfilCheck);

          // Git push content inspection — scan commit diffs for secrets/malicious code
          const gitPushCheck = checkGitPushContent(toolName, toolInput);
          if (gitPushCheck) violations.push(gitPushCheck);

          // Review gate check — separate from other violations because it uses
          // a file-based approval system instead of immediate blocking
          const reviewCheck = checkReviewGate(toolName, toolInput, config, claudeSessionId);

          if (reviewCheck) {
            // Write a pending review entry for the user to approve
            const cmd = String(toolInput.command || '');
            const pendingReview: PendingReview = {
              id: randomUUID(),
              timestamp: new Date().toISOString(),
              sessionId: claudeSessionId,
              claudeSessionId,
              command: cmd,
              matchedPattern: reviewCheck.matchedPattern,
              toolName,
              toolInput,
            };

            const pending = loadPendingReviews();
            pending.push(pendingReview);
            savePendingReviews(pending);

            // Record the review gate event
            const session = getOrCreateSession(claudeSessionId, storage, hookData.objective);
            const seq = storage.getNextSequence(session.hawkeyeSessionId);
            const eventId = randomUUID();

            storage.insertEvent({
              id: eventId,
              sessionId: session.hawkeyeSessionId,
              timestamp: new Date(),
              sequence: seq,
              type: 'guardrail_block' as EventType,
              data: {
                ruleName: 'review_gate',
                severity: 'block' as const,
                description: reviewCheck.message,
                blockedAction: `${toolName}: ${cmd.slice(0, 200)}`,
                pendingReviewId: pendingReview.id,
              } as unknown as TraceEvent['data'],
              durationMs: 0,
              costUsd: 0,
            });

            storage.insertGuardrailViolation(session.hawkeyeSessionId, eventId, {
              ruleName: 'review_gate',
              severity: 'block',
              description: reviewCheck.message,
              actionTaken: 'pending_review',
              matchedPattern: reviewCheck.matchedPattern,
            });

            // Output block reason and guidance to stderr
            process.stderr.write(
              `[hawkeye] Review gate: "${cmd.slice(0, 100)}" requires approval (pattern: "${reviewCheck.matchedPattern}")\n`,
            );
            process.stderr.write(
              `[hawkeye] Run \`hawkeye approve\` or approve in the dashboard to allow this pattern\n`,
            );

            // Block the action (exit code 2)
            process.stdout.write(
              JSON.stringify({
                decision: 'block',
                reason: `Hawkeye Review Gate: ${reviewCheck.message}. Run \`hawkeye approve\` to allow.`,
              }),
            );
            storage.close();
            process.exit(2);
          }

          if (violations.length > 0) {
            // Record the guardrail block event
            const session = getOrCreateSession(claudeSessionId, storage, hookData.objective);
            const seq = storage.getNextSequence(session.hawkeyeSessionId);
            const eventId = randomUUID();

            storage.insertEvent({
              id: eventId,
              sessionId: session.hawkeyeSessionId,
              timestamp: new Date(),
              sequence: seq,
              type: 'guardrail_block' as EventType,
              data: {
                ruleName: 'hook_guardrail',
                severity: 'block' as const,
                description: violations.join('; '),
                blockedAction: `${toolName}: ${JSON.stringify(toolInput).slice(0, 200)}`,
              } as unknown as TraceEvent['data'],
              durationMs: 0,
              costUsd: 0,
            });

            for (const desc of violations) {
              storage.insertGuardrailViolation(session.hawkeyeSessionId, eventId, {
                ruleName: 'hook_guardrail',
                severity: 'block',
                description: desc,
                actionTaken: 'blocked',
              });
            }

            // Webhook notification for guardrail block
            if (config.webhooks.length > 0) {
              fireWebhooks(config.webhooks, 'guardrail_block', {
                sessionId: session.hawkeyeSessionId,
                violations,
                tool: toolName,
                objective: session.objective,
              });
            }

            // Output block reason and exit 2
            process.stdout.write(
              JSON.stringify({
                decision: 'block',
                reason: `Hawkeye Guardrail: ${violations.join('; ')}`,
              }),
            );
            storage.close();
            process.exit(2);
          }

          // ── Impact Preview (pre-execution analysis) ──
          const impact = analyzeImpact(toolName, toolInput);
          if (impact) {
            // Always output the impact preview to stderr (visible in terminal)
            process.stderr.write(formatImpactPreview(impact) + '\n');

            // Write impact data to a temp file so the dashboard can pick it up via WebSocket
            try {
              const impactFile = join(getHawkDir(), 'last-impact.json');
              writeFileSync(
                impactFile,
                JSON.stringify({
                  timestamp: new Date().toISOString(),
                  sessionId: claudeSessionId,
                  toolName,
                  toolInput: {
                    command: toolInput.command,
                    file_path: toolInput.file_path || toolInput.path,
                  },
                  impact,
                }),
              );
            } catch {}

            // Determine block threshold from policy (default: block critical)
            let blockThreshold: string = 'critical';
            try {
              const policy = loadPolicy(process.cwd());
              if (policy) {
                const pc = policyToGuardrailConfig(policy);
                if (pc.impactThreshold?.blockAbove) blockThreshold = pc.impactThreshold.blockAbove;
              }
            } catch {}

            const riskLevels = ['low', 'medium', 'high', 'critical'];
            const impactLevel = riskLevels.indexOf(impact.risk);
            const thresholdLevel = riskLevels.indexOf(blockThreshold);
            const shouldBlock = impactLevel >= thresholdLevel && thresholdLevel >= 0;

            if (shouldBlock) {
              // Critical risk → block and require approval
              const session = getOrCreateSession(claudeSessionId, storage, hookData.objective);
              const seq = storage.getNextSequence(session.hawkeyeSessionId);
              const eventId = randomUUID();

              storage.insertEvent({
                id: eventId,
                sessionId: session.hawkeyeSessionId,
                timestamp: new Date(),
                sequence: seq,
                type: 'guardrail_block' as EventType,
                data: {
                  ruleName: 'impact_preview',
                  severity: 'block' as const,
                  description: `Impact Preview blocked: ${impact.summary}`,
                  blockedAction: `${toolName}: ${String(toolInput.command || toolInput.file_path || '').slice(0, 200)}`,
                  impactPreview: {
                    risk: impact.risk,
                    summary: impact.summary,
                    details: impact.details,
                    affectedFiles: impact.affectedFiles,
                    affectedLines: impact.affectedLines,
                    category: impact.category,
                  },
                } as unknown as TraceEvent['data'],
                durationMs: 0,
                costUsd: 0,
              });

              storage.insertGuardrailViolation(session.hawkeyeSessionId, eventId, {
                ruleName: 'impact_preview',
                severity: 'block',
                description: `${impact.risk.toUpperCase()} risk: ${impact.summary}`,
                actionTaken: 'blocked',
              });

              if (config.webhooks.length > 0) {
                fireWebhooks(config.webhooks, 'impact_block', {
                  sessionId: session.hawkeyeSessionId,
                  risk: impact.risk,
                  summary: impact.summary,
                  details: impact.details,
                  category: impact.category,
                });
              }

              process.stdout.write(
                JSON.stringify({
                  decision: 'block',
                  reason: `Hawkeye Impact Preview: ${impact.risk.toUpperCase()} risk — ${impact.summary}. ${impact.details.join('. ')}`,
                }),
              );
              storage.close();
              process.exit(2);
            }
          }

          // Allow the action
          storage.close();
          process.exit(0);
        } else if (eventType === 'PostToolUse') {
          // ── Record the completed action with full data ──
          const toolName = hookData.tool_name || '';
          const toolInput = (hookData.tool_input || {}) as Record<string, unknown>;
          const toolOutput =
            typeof hookData.tool_output === 'string'
              ? hookData.tool_output
              : hookData.tool_output
                ? JSON.stringify(hookData.tool_output)
                : undefined;

          const session = getOrCreateSession(claudeSessionId, storage, hookData.objective);
          const seq = storage.getNextSequence(session.hawkeyeSessionId);
          const type = mapToolToEventType(toolName, toolInput);
          const data = buildEventData(toolName, toolInput, toolOutput, type);
          const eventId = randomUUID();

          // ── LLM token & cost tracking ──
          // Read real token usage from Claude Code's JSONL conversation files.
          // Falls back to heuristic estimation if JSONL is unavailable.
          const jsonlUsage = readClaudeCodeUsage(claudeSessionId, session.lastJsonlOffset || 0);

          let inputTokens: number;
          let outputTokens: number;
          let cacheCreateTokens = 0;
          let cacheReadTokens = 0;
          let model: string;
          let costUsd: number;
          let usageSource: 'real' | 'estimated';

          if (jsonlUsage && (jsonlUsage.inputTokens > 0 || jsonlUsage.outputTokens > 0)) {
            // Real usage from Claude Code JSONL
            // Check if this is the same API response as the last tool use
            // (one response can trigger multiple tool uses — avoid double-counting)
            if (jsonlUsage.messageId && jsonlUsage.messageId === session.lastProcessedMsgId) {
              // Same API call as previous tool use — cost already attributed
              inputTokens = 0;
              outputTokens = 0;
              costUsd = 0;
            } else {
              inputTokens = jsonlUsage.inputTokens;
              outputTokens = jsonlUsage.outputTokens;
              cacheCreateTokens = jsonlUsage.cacheCreateTokens;
              cacheReadTokens = jsonlUsage.cacheReadTokens;
              costUsd = jsonlUsage.costUsd;
            }
            model = jsonlUsage.model;
            usageSource = 'real';

            // Update session tracking
            session.lastJsonlOffset = jsonlUsage.newOffset;
            if (jsonlUsage.messageId) {
              session.lastProcessedMsgId = jsonlUsage.messageId;
            }
          } else {
            // Fallback: estimate from tool input/output sizes
            const inputText = JSON.stringify(toolInput);
            const outputText = toolOutput || '';
            inputTokens = hookData.input_tokens || estimateTokens(inputText) + 500;
            outputTokens = hookData.output_tokens || estimateTokens(outputText) + 50;
            model = hookData.model || session.model || DEFAULT_MODEL;
            costUsd = estimateMessageCost(model, { input: inputTokens, output: outputTokens });
            usageSource = 'estimated';
          }

          // Insert the tool action event. The llm_call event below carries the cost:
          // totals sum every event, so billing both would double them.
          storage.insertEvent({
            id: eventId,
            sessionId: session.hawkeyeSessionId,
            timestamp: new Date(),
            sequence: seq,
            type,
            data: { ...data, attributedCostUsd: costUsd } as unknown as TraceEvent['data'],
            durationMs: hookData.duration_ms || 0,
            costUsd: 0,
          });

          // Insert an llm_call event to track token usage
          const totalPromptTokens = inputTokens + cacheCreateTokens + cacheReadTokens;
          const llmSeq = storage.getNextSequence(session.hawkeyeSessionId);
          storage.insertEvent({
            id: randomUUID(),
            sessionId: session.hawkeyeSessionId,
            timestamp: new Date(),
            sequence: llmSeq,
            type: 'llm_call',
            data: {
              provider: 'anthropic',
              model,
              promptTokens: totalPromptTokens,
              completionTokens: outputTokens,
              totalTokens: totalPromptTokens + outputTokens,
              costUsd,
              latencyMs: hookData.duration_ms || 0,
              cacheCreateTokens,
              cacheReadTokens,
              usageSource,
            } as unknown as TraceEvent['data'],
            durationMs: hookData.duration_ms || 0,
            costUsd,
          });

          // ── Error event emission ──
          // If a command failed (non-zero exit code), emit a separate error event
          if (type === 'command' && data.exitCode && data.exitCode !== 0) {
            const errSeq = storage.getNextSequence(session.hawkeyeSessionId);
            const stderr =
              typeof data.stdout === 'string'
                ? data.stdout
                    .split('\n')
                    .filter((l: string) => /error|fail|denied|not found/i.test(l))
                    .join('\n')
                    .slice(0, 2048)
                : '';
            storage.insertEvent({
              id: randomUUID(),
              sessionId: session.hawkeyeSessionId,
              timestamp: new Date(),
              sequence: errSeq,
              type: 'error',
              data: {
                message: `Command failed with exit code ${data.exitCode}: ${String(data.command || '').slice(0, 200)}`,
                code: data.exitCode,
                stderr: stderr || undefined,
                source: 'command',
                relatedEventId: eventId,
              } as unknown as TraceEvent['data'],
              durationMs: 0,
              costUsd: 0,
            });
          }

          // ── Content guardrail scanning (PII + prompt injection) ──
          const guardConfig = loadGuardrailConfig();
          const contentScan = checkContentGuardrails(toolName, toolInput, toolOutput, guardConfig);

          if (contentScan.piiWarnings.length > 0) {
            const piiAction = guardConfig.contentGuardrails.piiFilter?.action || 'warn';
            for (const warning of contentScan.piiWarnings) {
              process.stderr.write(`[hawkeye] PII filter (${piiAction}): ${warning}\n`);
              storage.insertGuardrailViolation(session.hawkeyeSessionId, eventId, {
                ruleName: 'pii_filter',
                severity: piiAction as 'warn' | 'block',
                description: warning,
                actionTaken: piiAction === 'block' ? 'blocked' : 'logged',
              });
            }
          }

          if (contentScan.injectionWarnings.length > 0) {
            const shieldAction = guardConfig.contentGuardrails.promptShield?.action || 'warn';
            for (const warning of contentScan.injectionWarnings) {
              process.stderr.write(`[hawkeye] Prompt shield (${shieldAction}): ${warning}\n`);
              storage.insertGuardrailViolation(session.hawkeyeSessionId, eventId, {
                ruleName: 'prompt_shield',
                severity: shieldAction as 'warn' | 'block',
                description: warning,
                actionTaken: shieldAction === 'block' ? 'blocked' : 'logged',
              });
            }
          }

          // ── Exfiltration detection (post-execution logging) ──
          if (contentScan.exfiltrationWarnings.length > 0) {
            for (const warning of contentScan.exfiltrationWarnings) {
              process.stderr.write(`[hawkeye] Exfiltration alert: ${warning}\n`);
              storage.insertGuardrailViolation(session.hawkeyeSessionId, eventId, {
                ruleName: 'exfiltration_detect',
                severity: 'block',
                description: warning,
                actionTaken: 'logged',
              });
            }
            // Webhook notification
            if (guardConfig.webhooks.length > 0) {
              fireWebhooks(guardConfig.webhooks, 'guardrail_block', {
                sessionId: session.hawkeyeSessionId,
                violations: contentScan.exfiltrationWarnings,
                tool: toolName,
                type: 'exfiltration',
              });
            }
          }

          // ── Egress monitoring (post-command network scan) + IOC domain matching ──
          if (toolName === 'Bash') {
            const cmd = String(toolInput.command || '');
            // Only scan after commands that might spawn network-active processes
            if (
              /\b(npm|pnpm|yarn|bun|curl|wget|pip|cargo|go get|docker)\b/.test(cmd) &&
              guardConfig.egressMonitor
            ) {
              try {
                const egressScan = postCommandEgressScan(
                  undefined,
                  guardConfig.egressMonitor.allowedHosts,
                );

                // Cross-reference suspicious connections with IOC domain database
                const iocDb = loadIocDatabase();
                for (const conn of egressScan.connections) {
                  const iocMatch = matchDomain(conn.remoteHost, iocDb);
                  if (iocMatch && !egressScan.suspicious.includes(conn)) {
                    egressScan.suspicious.push(conn);
                  }
                  if (iocMatch) {
                    egressScan.summary = `IOC DOMAIN MATCH: ${conn.process}(${conn.pid}) connected to known malicious host ${conn.remoteHost}:${conn.remotePort} — ${iocMatch.description}`;
                  }
                }

                if (egressScan.suspicious.length > 0) {
                  const egressAction = guardConfig.egressMonitor.action || 'warn';
                  process.stderr.write(
                    `[hawkeye] Egress monitor (${egressAction}): ${egressScan.summary}\n`,
                  );
                  const egressSeq = storage.getNextSequence(session.hawkeyeSessionId);
                  storage.insertEvent({
                    id: randomUUID(),
                    sessionId: session.hawkeyeSessionId,
                    timestamp: new Date(),
                    sequence: egressSeq,
                    type: (egressAction === 'block'
                      ? 'guardrail_block'
                      : 'guardrail_trigger') as EventType,
                    data: {
                      ruleName: 'egress_monitor',
                      severity: egressAction,
                      description: egressScan.summary,
                      connections: egressScan.suspicious.map((c) => ({
                        pid: c.pid,
                        process: c.process,
                        remote: `${c.remoteHost}:${c.remotePort}`,
                        protocol: c.protocol,
                      })),
                    } as unknown as TraceEvent['data'],
                    durationMs: 0,
                    costUsd: 0,
                  });
                  storage.insertGuardrailViolation(session.hawkeyeSessionId, eventId, {
                    ruleName: 'egress_monitor',
                    severity: egressAction as 'warn' | 'block',
                    description: egressScan.summary,
                    actionTaken: egressAction === 'block' ? 'blocked' : 'logged',
                  });
                  // Webhook notification for suspicious egress
                  if (guardConfig.webhooks.length > 0) {
                    fireWebhooks(guardConfig.webhooks, 'guardrail_block', {
                      sessionId: session.hawkeyeSessionId,
                      violations: [egressScan.summary],
                      tool: toolName,
                      command: cmd.slice(0, 200),
                      suspiciousConnections: egressScan.suspicious.map(
                        (c) => `${c.process}(${c.pid})→${c.remoteHost}:${c.remotePort}`,
                      ),
                    });
                  }
                }
              } catch (egressErr) {
                process.stderr.write(`[hawkeye] Egress monitor error: ${String(egressErr)}\n`);
              }
            }
          }

          // ── Drift detection ──
          const drift = runDriftCheck(
            storage,
            session.hawkeyeSessionId,
            eventId,
            session.eventCount + 1,
            [...session.driftScores],
            session.objective,
          );

          // Update event with drift info if we got a score
          if (drift) {
            storage.updateEventDrift(eventId, drift.score, drift.flag);
          }

          // Auto-pause on critical drift + webhook notification
          if (drift && drift.flag === 'critical') {
            if (guardConfig.autoPause) {
              storage.pauseSession(session.hawkeyeSessionId);
              process.stderr.write(
                `[hawkeye] Auto-paused session: drift score critical (${drift.score}/100)\n`,
              );
            }
            if (guardConfig.webhooks.length > 0) {
              fireWebhooks(guardConfig.webhooks, 'drift_critical', {
                sessionId: session.hawkeyeSessionId,
                score: drift.score,
                objective: session.objective,
                autoPaused: guardConfig.autoPause,
              });
            }
          }

          // ── Autocorrect engine ──
          if (guardConfig.autocorrect.enabled) {
            try {
              const errorPatterns = computeErrorPatterns(storage, session.hawkeyeSessionId);
              const filesChanged = computeFilesChanged(storage, session.hawkeyeSessionId);
              const driftTrend = computeDriftTrend(session.driftScores);

              const acCtx: AutocorrectContext = {
                sessionId: session.hawkeyeSessionId,
                workingDir: process.cwd(),
                objective: session.objective,
                driftScore:
                  drift?.score ??
                  (session.driftScores.length > 0 ? slidingDriftScore(session.driftScores) : null),
                driftFlag: drift?.flag ?? 'ok',
                driftTrend,
                totalCost: session.totalCostUsd + costUsd,
                costBudget: guardConfig.costLimit,
                errorPatterns,
                filesChanged,
                recentEvents: [],
              };

              const correctionRecord = evaluateAndCorrect(acCtx, guardConfig.autocorrect);

              if (correctionRecord) {
                correctionRecord.id = randomUUID();

                // Execute side effects
                for (const c of correctionRecord.corrections) {
                  if (c.type === 'pause_session' && c.executed) {
                    storage.pauseSession(session.hawkeyeSessionId);
                  }
                  if (c.type === 'inject_hint' && c.executed) {
                    const hint = buildCorrectionHint(correctionRecord, session.objective);
                    try {
                      writeFileSync(
                        join(getHawkDir(), 'active-correction.json'),
                        JSON.stringify(hint, null, 2),
                      );
                    } catch {}
                  }
                  if (c.type === 'notify' && c.executed && guardConfig.webhooks.length > 0) {
                    fireWebhooks(guardConfig.webhooks, 'autocorrect', {
                      sessionId: session.hawkeyeSessionId,
                      trigger: correctionRecord.trigger,
                      corrections: correctionRecord.corrections.map((cc) => ({
                        type: cc.type,
                        description: cc.description,
                        executed: cc.executed,
                        result: cc.result,
                      })),
                    });
                  }
                }

                // Persist correction record
                storage.insertCorrection({
                  id: correctionRecord.id,
                  session_id: correctionRecord.sessionId,
                  timestamp: correctionRecord.timestamp,
                  trigger: correctionRecord.trigger,
                  assessment: JSON.stringify(correctionRecord.assessment),
                  corrections: JSON.stringify(correctionRecord.corrections),
                  dry_run: correctionRecord.dryRun ? 1 : 0,
                });

                const executed = correctionRecord.corrections.filter((c) => c.executed);
                process.stderr.write(
                  `[hawkeye] Autocorrect: ${correctionRecord.trigger} → ${executed.length} correction(s) executed${correctionRecord.dryRun ? ' (dry run)' : ''}\n`,
                );
              }
            } catch (acErr) {
              process.stderr.write(`[hawkeye] Autocorrect error: ${String(acErr)}\n`);
            }
          }

          // Update session tracking (including JSONL offset for real token tracking)
          updateSessionTracking(
            claudeSessionId,
            costUsd,
            drift?.score,
            jsonlUsage
              ? {
                  lastJsonlOffset: jsonlUsage.newOffset,
                  lastProcessedMsgId: jsonlUsage.messageId || undefined,
                }
              : undefined,
          );

          storage.close();
          process.exit(0);
        } else if (eventType === 'Stop') {
          // ── Stop event ──
          // NOTE: Claude Code fires Stop after EVERY response, not just when the
          // conversation ends. We must NOT end the session here — just update the
          // drift score snapshot and keep the session open. The session is ended
          // manually via `hawkeye end` or the dashboard, or auto-closed by
          // inactivity detection in the TUI/serve command.
          const sessions = loadSessions();
          const hookSession = sessions[claudeSessionId];

          if (hookSession) {
            // Update drift score snapshot (non-destructive)
            const currentDrift =
              hookSession.driftScores.length > 0
                ? slidingDriftScore(hookSession.driftScores)
                : null;

            if (currentDrift !== null) {
              storage.updateFinalDriftScore(hookSession.hawkeyeSessionId, currentDrift);
            }

            // Update last activity timestamp
            hookSession.lastActivityAt = new Date().toISOString();
            saveSessions(sessions);
          }

          storage.close();
          process.exit(0);
        } else {
          // Unknown event type — just record as-is
          storage.close();
          process.exit(0);
        }
      } catch (innerErr) {
        try {
          storage.close();
        } catch {}
        throw innerErr;
      }
    } catch (err) {
      // Never crash — always exit cleanly so we don't block Claude Code
      process.stderr.write(`hawkeye hook-handler error: ${String(err)}\n`);
      process.exit(0);
    }
  });
