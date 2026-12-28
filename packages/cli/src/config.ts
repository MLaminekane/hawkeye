import { existsSync, readFileSync, renameSync, writeFileSync, chmodSync, mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { join } from 'node:path';

// ─── Shape (matches dashboard SettingsData & serve getDefaultConfig) ─────

export interface DriftSettings {
  enabled: boolean;
  checkEvery: number;
  provider: string;
  model: string;
  warningThreshold: number;
  criticalThreshold: number;
  contextWindow: number;
  /** Stop a session whose drift score becomes critical. */
  stopOnCritical?: boolean;
  ollamaUrl?: string;
  lmstudioUrl?: string;
}

export interface RecordingSettings {
  ignorePatterns: string[];
  maxStdoutBytes: number;
  captureLlmContent: boolean;
}

export interface DashboardSettings {
  openBrowser: boolean;
}

export interface GuardrailRuleSetting {
  name: string;
  type: string;
  enabled: boolean;
  action: string;
  config: Record<string, unknown>;
}

export interface ApiKeysSettings {
  anthropic?: string;
  openai?: string;
  deepseek?: string;
  mistral?: string;
  google?: string;
  // Plugin API keys
  notion?: string;
  slack?: string;
  github?: string;
  figma?: string;
  linear?: string;
  trello?: string;
  jira?: string;
  [key: string]: string | undefined;
}

export interface WebhookSettings {
  enabled: boolean;
  url: string;
  events: string[];
}

export interface AutocorrectSettings {
  enabled: boolean;
  dryRun: boolean;
  triggers: {
    driftCritical: boolean;
    errorRepeat: number;
    costThreshold: number;
  };
  actions: {
    rollbackFiles: boolean;
    pauseSession: boolean;
    injectHint: boolean;
    blockPattern: boolean;
  };
}

export interface HawkeyeConfig {
  drift: DriftSettings;
  guardrails: GuardrailRuleSetting[];
  apiKeys?: ApiKeysSettings;
  recording?: RecordingSettings;
  dashboard?: DashboardSettings;
  webhooks?: WebhookSettings[];
  autocorrect?: AutocorrectSettings;
}

// ─── Provider models ─────────────────────────────────────────

export const PROVIDER_MODELS: Record<string, string[]> = {
  ollama: [], // Populated dynamically from `ollama list` via /api/providers/local
  lmstudio: [], // Populated dynamically from LM Studio via /api/providers/local
  anthropic: [
    'claude-sonnet-4-6',
    'claude-opus-4-6',
    'claude-haiku-4-5',
    'claude-sonnet-4-5',
    'claude-opus-4-5',
  ],
  openai: [
    'gpt-4o',
    'gpt-4o-mini',
    'gpt-4.1',
    'gpt-4.1-mini',
    'gpt-4.1-nano',
    'gpt-5',
    'gpt-5-mini',
    'o3',
    'o3-mini',
    'o4-mini',
  ],
  deepseek: ['deepseek-chat', 'deepseek-reasoner'],
  mistral: [
    'mistral-large-latest',
    'mistral-medium-latest',
    'mistral-small-latest',
    'codestral-latest',
    'devstral-latest',
  ],
  google: ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash'],
};

// ─── Defaults ────────────────────────────────────────────────

export function getDefaultConfig(): HawkeyeConfig {
  return {
    drift: {
      enabled: true,
      checkEvery: 5,
      provider: 'ollama',
      model: 'llama3.2',
      warningThreshold: 60,
      criticalThreshold: 30,
      contextWindow: 10,
      stopOnCritical: false,
      ollamaUrl: 'http://localhost:11434',
      lmstudioUrl: 'http://localhost:1234/v1',
    },
    recording: {
      ignorePatterns: [],
      maxStdoutBytes: 10240,
      captureLlmContent: false,
    },
    dashboard: {
      openBrowser: true,
    },
    guardrails: [
      {
        name: 'protected_files',
        type: 'file_protect',
        enabled: true,
        action: 'block',
        config: {
          paths: [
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
        },
      },
      {
        name: 'dangerous_commands',
        type: 'command_block',
        enabled: true,
        action: 'block',
        config: {
          patterns: [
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
        },
      },
      {
        name: 'cost_limit',
        type: 'cost_limit',
        enabled: true,
        action: 'block',
        config: { maxUsdPerSession: 5.0, maxUsdPerHour: 2.0 },
      },
      {
        name: 'token_limit',
        type: 'token_limit',
        enabled: false,
        action: 'warn',
        config: { maxTokensPerSession: 500000 },
      },
      {
        name: 'project_scope',
        type: 'directory_scope',
        enabled: true,
        action: 'block',
        config: {
          blockedDirs: ['/etc', '/usr', '/var', '/sys', '/boot', '~/.ssh', '~/.gnupg', '~/.aws'],
        },
      },
      {
        name: 'network_lock',
        type: 'network_lock',
        enabled: false,
        action: 'block',
        config: { allowedHosts: [], blockedHosts: [] },
      },
      {
        name: 'review_gate',
        type: 'review_gate',
        enabled: false,
        action: 'block',
        config: { patterns: ['git push --force', 'git push -f', 'migrate', 'DROP DATABASE'] },
      },
    ],
    apiKeys: {},
    webhooks: [],
  };
}

// ─── Load / Save ─────────────────────────────────────────────

export function configPath(cwd: string): string {
  return join(cwd, '.hawkeye', 'config.json');
}

export function normalizeLmStudioUrl(url?: string): string {
  const trimmed = (url || 'http://localhost:1234/v1').trim();
  const withoutTrailingSlash = trimmed.endsWith('/') ? trimmed.slice(0, -1) : trimmed;
  if (withoutTrailingSlash.endsWith('/v1')) {
    return withoutTrailingSlash;
  }
  return `${withoutTrailingSlash}/v1`;
}

export function loadConfig(cwd: string): HawkeyeConfig {
  const p = configPath(cwd);
  if (existsSync(p)) {
    try {
      const raw = JSON.parse(readFileSync(p, 'utf-8'));
      // Merge with defaults to fill missing fields
      const def = getDefaultConfig();
      const drift = { ...def.drift, ...raw.drift };
      drift.lmstudioUrl = normalizeLmStudioUrl(drift.lmstudioUrl);
      return {
        drift,
        guardrails: raw.guardrails || def.guardrails,
        apiKeys: { ...def.apiKeys, ...raw.apiKeys },
        recording: { ...def.recording, ...raw.recording },
        dashboard: { ...def.dashboard, ...raw.dashboard },
        webhooks: raw.webhooks || [],
        autocorrect: raw.autocorrect
          ? {
              enabled: raw.autocorrect.enabled ?? false,
              dryRun: raw.autocorrect.dryRun ?? false,
              triggers: {
                driftCritical: true,
                errorRepeat: 3,
                costThreshold: 85,
                ...raw.autocorrect.triggers,
              },
              actions: {
                rollbackFiles: true,
                pauseSession: true,
                injectHint: true,
                blockPattern: true,
                ...raw.autocorrect.actions,
              },
            }
          : undefined,
      };
    } catch {
      return getDefaultConfig();
    }
  }
  return getDefaultConfig();
}

/**
 * Keeps what this program does not edit, such as `protection` and `alerts`. Refuses a damaged
 * file: `loadConfig` answered with the defaults, and saving them would delete the real rules.
 */
export function saveConfig(cwd: string, config: HawkeyeConfig): void {
  const dir = join(cwd, '.hawkeye');
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, 0o700);
  }
  const p = configPath(cwd);
  let existing: object = {};
  if (existsSync(p)) {
    try {
      existing = JSON.parse(readFileSync(p, 'utf-8')) as object;
    } catch (error) {
      throw new Error(`${p} is not valid JSON, fix it first (${(error as Error).message})`, {
        cause: error,
      });
    }
  }
  const normalizedConfig: HawkeyeConfig = {
    ...existing,
    ...config,
    drift: {
      ...config.drift,
      lmstudioUrl: normalizeLmStudioUrl(config.drift.lmstudioUrl),
    },
  };
  config.drift.lmstudioUrl = normalizedConfig.drift.lmstudioUrl;
  // A crash in the middle of a write would leave half a file.
  const draft = `${p}.${process.pid}.tmp`;
  writeFileSync(draft, JSON.stringify(normalizedConfig, null, 2), {
    encoding: 'utf-8',
    mode: 0o600,
  });
  renameSync(draft, p);
}

// ─── Developer identity ───────────────────────────────────────

/** Get the current developer name from git config or OS user. */
export function getDeveloperName(): string {
  try {
    return execSync('git config user.name', { encoding: 'utf-8', timeout: 3000 }).trim();
  } catch {
    return process.env.USER || process.env.USERNAME || 'unknown';
  }
}
