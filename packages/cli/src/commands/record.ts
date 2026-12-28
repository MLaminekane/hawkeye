import { Command } from 'commander';
import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { existsSync, mkdirSync, writeFileSync, openSync } from 'node:fs';
import { ReadStream } from 'node:tty';
import chalk from 'chalk';
import {
  createRecorder,
  DEFAULT_DRIFT_MODELS,
  guardrailEventData,
  Logger,
  type DriftCheckResult,
  type GuardrailViolation,
  type TraceEvent,
} from '@mklamine/hawkeye-core';
import { RecordOverlay } from './record-overlay.js';
import { loadConfig, getDefaultConfig } from '../config.js';
import { Guard } from '../guard.js';
import { createCodexSessionBridge, type CodexSessionBridge } from './codex-session.js';

export const recordCommand = new Command('record')
  .alias('watch')
  .description('Record an AI agent session')
  .requiredOption('-o, --objective <text>', 'The objective for this session')
  .option('-a, --agent <name>', 'Agent name (auto-detected from command)', 'unknown')
  .option('-m, --model <name>', 'Model name')
  .option('-s, --session <id>', 'Attach to an existing session instead of creating a new one')
  .option('--no-drift', 'Disable drift detection')
  .option('--no-guardrails', 'Disable guardrails')
  .argument('[command...]', 'The command to run (after --)')
  .action(async (commandArgs: string[], options) => {
    if (commandArgs.length === 0) {
      console.error(chalk.red('Error: No command specified.'));
      console.error(chalk.dim('Usage: hawkeye record -o "objective" -- <command>'));
      process.exit(1);
    }

    const cwd = process.cwd();
    const hawkDir = join(cwd, '.hawkeye');
    const dbPath = join(hawkDir, 'traces.db');

    // Suppress verbose INFO logs — show only warnings/errors (clean output like Claude Code)
    if (!process.env.HAWKEYE_LOG_LEVEL) {
      Logger.setGlobalLevel('warn');
    }

    // Auto-create .hawkeye + config + DB if they don't exist (zero-config)
    if (!existsSync(hawkDir)) {
      mkdirSync(hawkDir, { recursive: true });
    }
    const cfgPath = join(hawkDir, 'config.json');
    if (!existsSync(cfgPath)) {
      writeFileSync(cfgPath, JSON.stringify(getDefaultConfig(), null, 2), 'utf-8');
    }

    // Detect agent from command
    const agentCommand = commandArgs[0];
    const agent = options.agent !== 'unknown' ? options.agent : detectAgent(agentCommand);

    // For Claude Code, recommend hooks instead of record (preload doesn't work with bundled runtime)
    if (agent === 'claude-code') {
      console.log(chalk.yellow('  Note: Claude Code uses a bundled Node.js runtime.'));
      console.log(
        chalk.yellow('  For full event capture (LLM costs, drift, guardrails), use hooks:'),
      );
      console.log('');
      console.log(chalk.cyan('    hawkeye hooks install'));
      console.log(
        chalk.dim('    Then use Claude Code normally — events are captured automatically.'),
      );
      console.log('');
      console.log(
        chalk.dim('  Continuing with record mode (file events + partial network capture)...'),
      );
      console.log('');
    }

    const config = loadConfig(cwd);
    const guard = await Guard.open(cwd);
    if (guard.config.problem) console.log(chalk.yellow(`  ${guard.config.problem}`));

    // Inject saved API keys into current process env (for drift engine)
    // and they will also be inherited by the child process via ...process.env
    const keyMap: Record<string, string> = {
      anthropic: 'ANTHROPIC_API_KEY',
      openai: 'OPENAI_API_KEY',
      deepseek: 'DEEPSEEK_API_KEY',
      mistral: 'MISTRAL_API_KEY',
      google: 'GOOGLE_API_KEY',
    };
    if (config.apiKeys) {
      for (const [provider, envVar] of Object.entries(keyMap)) {
        const key = config.apiKeys[provider as keyof typeof config.apiKeys];
        if (key && !process.env[envVar]) {
          process.env[envVar] = key;
        }
      }
    }

    // Auto-detect drift provider from model (e.g. "deepseek/deepseek-flash" → deepseek)
    let driftProvider = config.drift.provider as
      'ollama' | 'anthropic' | 'openai' | 'lmstudio' | 'deepseek' | 'mistral' | 'google';
    let driftModel = config.drift.model;
    if (options.model && options.model.includes('/')) {
      const detectedProvider = options.model.split('/')[0].toLowerCase();
      const validProviders = [
        'ollama',
        'anthropic',
        'openai',
        'lmstudio',
        'deepseek',
        'mistral',
        'google',
      ];
      if (validProviders.includes(detectedProvider)) {
        driftProvider = detectedProvider as typeof driftProvider;
        // Use a sensible default drift model for the detected provider
        driftModel =
          detectedProvider === 'lmstudio'
            ? options.model.split('/').slice(1).join('/')
            : DEFAULT_DRIFT_MODELS[detectedProvider] || driftModel;
      }
    }

    const recorder = createRecorder({
      objective: options.objective,
      agent,
      model: options.model,
      workingDir: cwd,
      dbPath,
      sessionId: options.session,
      ignoredPaths: config.recording?.ignorePatterns,
      maxStdoutBytes: config.recording?.maxStdoutBytes,
      capturePrompts: config.recording?.captureLlmContent,
      drift:
        options.drift !== false
          ? {
              enabled: config.drift.enabled,
              checkEvery: config.drift.checkEvery,
              provider: driftProvider,
              model: driftModel,
              thresholds: {
                warning: config.drift.warningThreshold,
                critical: config.drift.criticalThreshold,
              },
              contextWindow: config.drift.contextWindow,
              autoPause: false,
              ollamaUrl: config.drift.ollamaUrl,
              lmstudioUrl: config.drift.lmstudioUrl,
            }
          : {
              enabled: false,
              checkEvery: 5,
              provider: 'ollama' as const,
              model: '',
              thresholds: { warning: 60, critical: 30 },
              contextWindow: 10,
              autoPause: false,
            },
      guardrails:
        options.guardrails !== false
          ? {
              enabled: true,
              rules: guard.config,
            }
          : { enabled: false, rules: [] },
    });

    // Live terminal overlay
    const overlay = new RecordOverlay({
      sessionId: recorder.sessionId,
      objective: options.objective,
      agent,
    });

    let eventCount = 0;
    let totalCostUsd = 0;
    let childProcess: ChildProcess | null = null;
    let codexBridge: CodexSessionBridge | null = null;
    let promptingDrift = false;
    let cleaned = false;

    const cleanup = (status: 'completed' | 'aborted') => {
      if (cleaned) return;
      cleaned = true;
      codexBridge?.stop();
      overlay.stop();
      recorder.stop(status);
      console.log('');
      console.log(chalk.green(`● Session ${status}: ${chalk.bold(recorder.sessionId)}`));
      console.log(chalk.dim(`  View: hawkeye stats ${recorder.sessionId}`));
    };

    // Read a single keypress from /dev/tty (works even when stdin is inherited by child)
    function promptDriftAction(): Promise<'continue' | 'pause' | 'abort'> {
      return new Promise((resolve) => {
        try {
          const fd = openSync('/dev/tty', 'r');
          const ttyIn = new ReadStream(fd);
          ttyIn.setRawMode(true);
          ttyIn.resume();
          ttyIn.once('data', (data: Buffer) => {
            const key = data.toString().toLowerCase();
            ttyIn.setRawMode(false);
            ttyIn.destroy();
            if (key === 'a') resolve('abort');
            else if (key === 'p') resolve('pause');
            else resolve('continue');
          });
        } catch {
          // /dev/tty not available (CI, piped mode) — auto-continue
          resolve('continue');
        }
      });
    }

    // Wire up drift alerts with interactive prompt for critical
    recorder.onDriftAlert((result: DriftCheckResult) => {
      overlay.update({ driftScore: result.score, driftFlag: result.flag });

      if (result.flag === 'critical' && !promptingDrift) {
        promptingDrift = true;
        recorder.pause();
        overlay.stop();

        guard.alert('drift', {
          session: recorder.sessionId,
          project: cwd,
          agent,
          score: result.score,
          reason: result.reason,
        });

        console.error('');
        console.error(chalk.red('  ┌─ DRIFT CRITICAL ──────────────────────────────────────────┐'));
        console.error(chalk.red(`  │  Score: ${result.score}/100`));
        console.error(chalk.dim(`  │  ${result.reason}`));
        if (result.suggestion) {
          console.error(chalk.dim(`  │  Suggestion: ${result.suggestion}`));
        }
        console.error('  │');
        console.error(
          `  │  ${chalk.green('[C]')}ontinue   ${chalk.yellow('[P]')}ause   ${chalk.red('[A]')}bort`,
        );
        console.error(
          chalk.red('  └────────────────────────────────────────────────────────────┘'),
        );

        promptDriftAction().then((action) => {
          promptingDrift = false;
          if (action === 'abort') {
            console.error(chalk.red('  Aborting session...'));
            if (childProcess) childProcess.kill('SIGTERM');
            cleanup('aborted');
            process.exit(1);
          } else if (action === 'pause') {
            console.error(chalk.yellow('  Session paused. Recording suspended.'));
            overlay.update({ paused: true });
            overlay.start();
          } else {
            recorder.resume();
            console.error(chalk.green('  Continuing...'));
            overlay.update({ paused: false });
            overlay.start();
          }
        });
      } else if (result.flag === 'warning') {
        overlay.stop();
        console.error('');
        console.error(chalk.yellow(`  ⚠ DRIFT WARNING — Score: ${result.score}/100`));
        console.error(chalk.dim(`    ${result.reason}`));
        if (result.suggestion) {
          console.error(chalk.dim(`    Suggestion: ${result.suggestion}`));
        }
        console.error('');
        overlay.start();
      }
    });

    // Wire up guardrail violations
    recorder.onGuardrailViolation((violation: GuardrailViolation) => {
      overlay.stop();
      console.error('');
      if (violation.severity === 'block') {
        // Seen after the fact: the Node preload is what refuses, and reports separately.
        guard.alert('violation', {
          session: recorder.sessionId,
          project: cwd,
          agent,
          reason: violation.description,
        });
        console.error(chalk.red(`  ⛔ FORBIDDEN ACTION DETECTED [${violation.ruleName}]`));
      } else {
        console.error(chalk.yellow(`  ⚠ GUARDRAIL WARNING [${violation.ruleName}]`));
      }
      console.error(chalk.dim(`    ${violation.description}`));
      console.error('');
      overlay.start();
    });

    // Track events for overlay
    recorder.onEvent((event) => {
      eventCount++;
      if (event.costUsd) totalCostUsd += event.costUsd;
      const summary = getEventSummary(event);
      overlay.update({
        eventCount,
        costUsd: totalCostUsd,
        lastEventType: event.type,
        lastEventSummary: summary,
      });
    });

    recorder.start();
    overlay.start();

    // Write the network preload script for child process interception
    const preloadPath = join(hawkDir, '_preload.mjs');
    writeFileSync(preloadPath, generatePreloadScript());

    // The preload applies the same policy inside the Node programs we start.
    const guardrailEnv: Record<string, string> = {};
    if (options.guardrails !== false) {
      guardrailEnv.HAWKEYE_RECORD_POLICY = JSON.stringify({
        project: cwd,
        policy: guard.config.policy,
      });
    }

    // Spawn the wrapped command with IPC channel + network preload
    const [cmd, ...args] = commandArgs;
    const existingNodeOpts = process.env.NODE_OPTIONS || '';
    const childStartTimeMs = Date.now();

    // Record the top-level agent launch immediately so interactive CLIs keep a real TTY
    // without sacrificing timeline visibility in Hawkeye.
    recorder.recordCommandEvent({
      command: cmd,
      args,
      cwd,
    });

    if (agent === 'codex') {
      codexBridge = createCodexSessionBridge({
        cwd,
        startTimeMs: childStartTimeMs,
        onCommand: (event) => {
          recorder.recordCommandEvent(event);
        },
      });
      codexBridge.start();
    }

    childProcess = spawn(cmd, args, {
      cwd,
      stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
      env: {
        ...process.env,
        ...guardrailEnv,
        NODE_OPTIONS: `${existingNodeOpts} --import file://${preloadPath}`.trim(),
      },
    });

    // Listen for LLM events, network block events, and guardrail block events from child process via IPC
    childProcess.on('message', (msg: unknown) => {
      const m = msg as {
        type?: string;
        event?: Record<string, unknown>;
        blocked?: boolean;
        kind?: string;
        rule?: string;
        detail?: string;
        reason?: string;
      };
      if (m?.type === 'hawkeye:llm' && m.event) {
        recorder.recordLlmEvent(m.event as unknown as import('@mklamine/hawkeye-core').LlmEvent);
      } else if (m?.type === 'hawkeye:guard' && m.blocked && m.reason) {
        const rule = m.rule ?? 'policy';
        const action = m.detail ?? '';
        recorder.recordTraceEvent(
          'guardrail_block',
          guardrailEventData(
            {
              ruleName: rule,
              severity: 'block',
              description: m.reason,
              actionTaken: 'blocked',
            },
            action,
            m.kind ?? 'command',
          ) as unknown as TraceEvent['data'],
        );
        const entry = {
          actor: agent,
          agent,
          project: cwd,
          session: recorder.sessionId,
          action,
          reason: m.reason,
        };
        guard.store.append({ ...entry, kind: 'decision', decision: 'deny' });
        guard.alert('blocked', entry);
        overlay.stop();
        console.error('');
        console.error(chalk.red(`  ⛔ BLOCKED [${rule}]`));
        console.error(chalk.dim(`    ${m.reason}`));
        console.error('');
        overlay.start();
      }
    });

    // `hawkeye stop` ends a recorded program too.
    const stopWatch = setInterval(() => {
      const stop = guard.store.stopped(recorder.sessionId);
      if (!stop) return;
      clearInterval(stopWatch);
      overlay.stop();
      console.error(chalk.red(`  ⛔ Stopped by ${stop.by}: ${stop.reason}`));
      childProcess?.kill('SIGTERM');
      setTimeout(() => childProcess?.kill('SIGKILL'), 5000).unref();
    }, 1000);
    stopWatch.unref();

    // Ignore IPC disconnect errors (child may not be Node.js)
    childProcess.on('error', () => {});

    childProcess.on('close', (code) => {
      cleanup(code === 0 ? 'completed' : 'aborted');
      process.exit(code ?? 1);
    });

    process.on('SIGINT', () => {
      cleanup('aborted');
      try {
        childProcess?.kill('SIGINT');
      } catch {}
      process.exit(130);
    });

    process.on('SIGTERM', () => {
      cleanup('aborted');
      try {
        childProcess?.kill('SIGTERM');
      } catch {}
      process.exit(143);
    });
  });

function getEventSummary(event: import('@mklamine/hawkeye-core').TraceEvent): string {
  const d = event.data as unknown as Record<string, unknown>;
  switch (event.type) {
    case 'command':
      return `${d.command || ''} ${((d.args as string[]) || []).join(' ')}`.trim();
    case 'file_write':
      return `Modified ${d.path || ''}`;
    case 'file_delete':
      return `Deleted ${d.path || ''}`;
    case 'file_read':
      return `Read ${d.path || ''}`;
    case 'llm_call':
      return `${d.provider}/${d.model} (${d.totalTokens || 0} tokens)`;
    case 'api_call':
      return `${d.method || 'GET'} ${d.url || ''}`;
    case 'guardrail_trigger':
      return String(d.description || d.ruleName || '');
    case 'error':
      return String(d.message || d.error || 'Error');
    default:
      return event.type;
  }
}

function detectAgent(command: string): string {
  const lower = command.toLowerCase();
  if (lower.includes('claude')) return 'claude-code';
  if (lower.includes('copilot')) return 'copilot';
  if (lower.includes('autogpt') || lower.includes('auto-gpt')) return 'autogpt';
  if (lower.includes('crewai')) return 'crewai';
  if (lower.includes('aider')) return 'aider';
  return command;
}

/**
 * Generates a self-contained ESM preload script that monkey-patches
 * http/https.request AND globalThis.fetch in the child process to capture
 * LLM API calls and send them back to the parent process via IPC.
 *
 * fetch() patching is critical because modern SDKs (Anthropic SDK, OpenAI SDK)
 * use Node.js native fetch (undici) which bypasses http.request entirely.
 */
function generatePreloadScript(): string {
  const guardUrl = pathToFileURL(join(import.meta.dirname, '..', 'preload-guard.js')).href;
  return `
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';

const LLM_HOSTS = new Set([
  'api.anthropic.com', 'api.openai.com',
  'api.deepseek.com', 'api.mistral.ai',
  'generativelanguage.googleapis.com',
  'localhost:11434', '127.0.0.1:11434',
  'localhost:1234', '127.0.0.1:1234',
]);

// ── Commands, files and hosts ──
const { networkRefusal, costOf } = await import(${JSON.stringify(guardUrl)});

function blockedRequest(hostname, port, url) {
  // Model providers stay reachable under an allowlist: the agent cannot work without them.
  const hostPort = port ? hostname + ':' + port : hostname;
  if (LLM_HOSTS.has(hostPort) || LLM_HOSTS.has(hostname)) return null;
  return networkRefusal(url);
}

const LLM_PATHS = {
  '/v1/messages': 'anthropic',
  '/v1/chat/completions': 'openai',
  '/api/generate': 'ollama',
  '/api/chat': 'ollama',
};

function sendEvent(event) {
  try {
    if (typeof process.send === 'function') {
      process.send({ type: 'hawkeye:llm', event });
    }
  } catch {}
}

function detectProvider(hostname, port, path, headers) {
  const hostPort = port ? hostname + ':' + port : hostname;
  if (LLM_HOSTS.has(hostPort) || LLM_HOSTS.has(hostname)) {
    if (hostPort === 'localhost:1234' || hostPort === '127.0.0.1:1234') return 'lmstudio';
    if (hostname.includes('anthropic')) return 'anthropic';
    if (hostname.includes('openai')) return 'openai';
    if (hostname.includes('deepseek')) return 'deepseek';
    if (hostname.includes('mistral')) return 'mistral';
    if (hostname.includes('googleapis')) return 'google';
    return 'ollama';
  }
  if (LLM_HOSTS.has(hostname)) {
    if (hostname.includes('anthropic')) return 'anthropic';
    if (hostname.includes('openai')) return 'openai';
    if (hostname.includes('deepseek')) return 'deepseek';
    if (hostname.includes('mistral')) return 'mistral';
    if (hostname.includes('googleapis')) return 'google';
    return 'ollama';
  }
  const basePath = (path || '/').split('?')[0];
  if (LLM_PATHS[basePath]) {
    const lp = LLM_PATHS[basePath];
    if (lp === 'anthropic') {
      if (headers && (headers['anthropic-version'] || headers['x-api-key'])) return 'anthropic';
      return null;
    }
    return lp;
  }
  return null;
}

// Anthropic counts cached input apart; everywhere else it is part of the input.
function anthropicTokens(u) {
  const cacheCreate = u.cache_creation_input_tokens || 0;
  const cacheRead = u.cache_read_input_tokens || 0;
  return {
    input: (u.input_tokens || 0) + cacheCreate + cacheRead,
    output: u.output_tokens || 0,
    cacheCreate,
    cacheRead,
  };
}

function llmEvent(provider, { model, input, output, cacheCreate = 0, cacheRead = 0 }, latencyMs) {
  return {
    provider,
    model,
    promptTokens: input,
    completionTokens: output,
    totalTokens: input + output,
    cacheCreateTokens: cacheCreate,
    cacheReadTokens: cacheRead,
    costUsd: costOf(model, input, output, cacheCreate, cacheRead),
    latencyMs,
  };
}

function extractTokens(provider, body) {
  const u = body.usage || {};
  if (provider === 'anthropic') {
    return { model: body.model || 'unknown', ...anthropicTokens(u) };
  }
  if (provider === 'openai' || provider === 'lmstudio') {
    return {
      model: body.model || 'unknown',
      input: u.prompt_tokens || 0,
      output: u.completion_tokens || 0,
      cacheRead: u.prompt_tokens_details?.cached_tokens || 0,
    };
  }
  return { model: body.model || 'unknown', input: body.prompt_eval_count || 0, output: body.eval_count || 0 };
}

// ── Patch fetch() (used by Anthropic SDK, OpenAI SDK, and modern Node.js apps) ──
const originalFetch = globalThis.fetch;
if (originalFetch) {
  globalThis.fetch = async function patchedFetch(input, init) {
    const startTime = Date.now();
    let url;
    try {
      if (typeof input === 'string') {
        url = new URL(input);
      } else if (input instanceof URL) {
        url = input;
      } else if (input && typeof input === 'object' && input.url) {
        url = new URL(input.url);
      }
    } catch {}

    if (!url) return originalFetch.call(this, input, init);

    // ── Network lock check before making the request ──
    const blockReason = blockedRequest(url.hostname, url.port, url.href);
    if (blockReason) throw new Error(blockReason);

    const headers = {};
    const rawHeaders = init?.headers || (input && typeof input === 'object' ? input.headers : null);
    if (rawHeaders) {
      if (typeof rawHeaders.forEach === 'function') {
        rawHeaders.forEach((v, k) => { headers[k.toLowerCase()] = v; });
      } else if (typeof rawHeaders === 'object') {
        for (const [k, v] of Object.entries(rawHeaders)) {
          headers[k.toLowerCase()] = v;
        }
      }
    }

    const provider = detectProvider(url.hostname, url.port, url.pathname, headers);
    if (!provider) return originalFetch.call(this, input, init);

    const response = await originalFetch.call(this, input, init);
    if (!response.ok) return response;

    // Clone so we can read the body without consuming the original
    const cloned = response.clone();
    const contentType = response.headers.get('content-type') || '';

    cloned.text().then((text) => {
      try {
        const latencyMs = Date.now() - startTime;

        if (contentType.includes('text/event-stream')) {
          // SSE streaming response (Anthropic/OpenAI streaming mode)
          // Parse SSE events to extract usage from message_start + message_delta
          const total = { model: 'unknown', input: 0, output: 0 };
          for (const line of text.split('\\n')) {
            if (!line.startsWith('data: ')) continue;
            const data = line.slice(6).trim();
            if (data === '[DONE]') continue;
            try {
              const evt = JSON.parse(data);
              // Anthropic streaming: message_start has the model and the input tokens
              if (evt.type === 'message_start' && evt.message) {
                Object.assign(total, anthropicTokens(evt.message.usage || {}));
                total.model = evt.message.model || total.model;
              }
              // Anthropic streaming: message_delta has output_tokens
              if (evt.type === 'message_delta' && evt.usage) {
                total.output = evt.usage.output_tokens || 0;
              }
              // OpenAI streaming: the last chunk may have usage
              if (evt.usage?.prompt_tokens) Object.assign(total, extractTokens('openai', evt));
              if (evt.model) total.model = evt.model;
            } catch {}
          }
          if (total.input > 0 || total.output > 0) sendEvent(llmEvent(provider, total, latencyMs));
        } else {
          // Regular JSON response (non-streaming)
          const json = JSON.parse(text);
          sendEvent(llmEvent(provider, extractTokens(provider, json), latencyMs));
        }
      } catch {}
    }).catch(() => {});

    return response;
  };
}

// ── Patch http/https.request (used by older Node.js apps and libraries) ──
function patchModule(mod) {
  const origRequest = mod.request;
  mod.request = function(...args) {
    const first = args[0];
    let hostname, port, path, method;
    if (typeof first === 'string') {
      try { const u = new URL(first); hostname = u.hostname; port = u.port; path = u.pathname; method = 'GET'; } catch { return origRequest.apply(this, args); }
    } else if (first instanceof URL) {
      hostname = first.hostname; port = first.port; path = first.pathname; method = 'GET';
    } else if (first && typeof first === 'object') {
      hostname = (first.hostname || first.host || '').split(':')[0];
      port = first.port ? String(first.port) : (first.hostname || first.host || '').split(':')[1];
      path = first.path || '/';
      method = first.method || 'GET';
    } else { return origRequest.apply(this, args); }

    // ── Network lock check before making the request ──
    const proto = mod === https ? 'https:' : 'http:';
    const fullUrl = proto + '//' + hostname + (port ? ':' + port : '') + (path || '/');
    const blockReason = blockedRequest(hostname, port, fullUrl);
    if (blockReason) {
      // Return a fake request that immediately errors
      const fakeReq = origRequest.call(this, { hostname: 'localhost', port: 1, path: '/__hawkeye_blocked' });
      process.nextTick(() => {
        fakeReq.destroy(new Error(blockReason));
      });
      return fakeReq;
    }

    const req = origRequest.apply(this, args);
    const headers = (first && typeof first === 'object' && !(first instanceof URL)) ? (first.headers || {}) : {};
    const provider = detectProvider(hostname, port, path, headers);
    if (!provider) return req;

    const startTime = Date.now();
    let requestBody = '';
    const origWrite = req.write.bind(req);
    const origEnd = req.end.bind(req);

    req.write = function(chunk, ...rest) {
      if (chunk) requestBody += typeof chunk === 'string' ? chunk : chunk.toString();
      return origWrite(chunk, ...rest);
    };
    req.end = function(chunk, ...rest) {
      if (chunk && typeof chunk !== 'function') requestBody += typeof chunk === 'string' ? chunk : chunk.toString();
      return origEnd(chunk, ...rest);
    };

    req.on('response', (res) => {
      let responseBody = '';
      res.on('data', (chunk) => { responseBody += chunk.toString(); });
      res.on('end', () => {
        if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) return;
        try {
          const json = JSON.parse(responseBody);
          sendEvent(llmEvent(provider, extractTokens(provider, json), Date.now() - startTime));
        } catch {}
      });
    });

    return req;
  };
}

patchModule(http);
patchModule(https);
for (const mod of [http, https]) {
  // The original get() calls the unpatched request() internally.
  mod.get = (...args) => {
    const req = mod.request(...args);
    req.end();
    return req;
  };
}
// Make named imports such as { request } see the patched functions.
syncBuiltinESMExports();
`;
}
