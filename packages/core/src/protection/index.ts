/**
 * Protection engine. Published as `@mklamine/hawkeye-core/protection` so the hook
 * can load it without the rest of the SDK.
 */

export {
  defaultPolicy,
  evaluate,
  isCriticalTool,
  matchesCommand,
  type Evaluation,
  type EvaluationContext,
  type PathRule,
  type ProtectionPolicy,
  type SessionTaint,
  type ToolCall,
} from './engine.js';
export {
  findCredentials,
  redact,
  redactDeep,
  scanForInjection,
  type InjectionResult,
} from './content.js';
export { toOcsf, toOtlpLogs, type ExportFormat } from './export.js';
export { onlyReads } from './freeze.js';
export { overlap, type NamedDeletion } from './commands.js';
export { canonical, classifyPath, resolvePath, type PathClass, type PathContext } from './paths.js';
export { parseShell, type ParsedShell, type ShellCommand } from './shell.js';
export {
  signal,
  signalCatalogue,
  type Category,
  type Decision,
  type Signal,
  type SignalId,
} from './signals.js';
export {
  buildPolicy,
  settingsHash,
  weakeningSettings,
  type Budget,
  type LoadedPolicy,
  type PolicySource,
  type ProtectionSettings,
  type RuleSource,
} from './policy.js';
export {
  fingerprint,
  GuardStore,
  hawkeyeHome,
  PENDING_LIFETIME,
  type ApprovalDetail,
  type ApprovalRequest,
  type ApprovalScope,
  type AuditCheck,
  type AuditEntry,
  type AuditInput,
  type AuditKind,
  type OutboxItem,
  type SessionState,
  type StopOrder,
} from './store.js';
