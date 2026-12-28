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
export { classifyPath, resolvePath, type PathClass, type PathContext } from './paths.js';
export { parseShell, type ParsedShell, type ShellCommand } from './shell.js';
export {
  signal,
  signalCatalogue,
  type Category,
  type Decision,
  type Signal,
  type SignalId,
} from './signals.js';
