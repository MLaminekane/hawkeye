import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, normalizeLmStudioUrl } from './config.js';

interface ClineProfile {
  provider: string;
  model: string;
}

export function inferAgentName(agentCommand: string): string {
  if (/^cline(?:\/|$)/.test(agentCommand.trim())) return 'cline';
  if (/^(claude-api|anthropic)\//.test(agentCommand.trim())) return 'claude';
  const firstSegment = agentCommand.trim().split(/\s+/)[0] || agentCommand.trim();
  return firstSegment.split('/').pop() || firstSegment;
}

function parseClineProfile(agentCmd: string): ClineProfile | null {
  const match = agentCmd.trim().match(/^cline\/([^/]+)\/(.+)$/);
  if (!match) return null;
  return {
    provider: match[1] || '',
    model: match[2] || '',
  };
}

export function injectConfiguredApiKeys(
  env: NodeJS.ProcessEnv,
  cwd: string,
  agentCmd?: string,
): NodeJS.ProcessEnv {
  const merged = { ...env };
  const config = loadConfig(cwd);
  const keyMap: Record<string, string> = {
    anthropic: 'ANTHROPIC_API_KEY',
    openai: 'OPENAI_API_KEY',
    deepseek: 'DEEPSEEK_API_KEY',
    mistral: 'MISTRAL_API_KEY',
    google: 'GOOGLE_API_KEY',
  };

  // When the agent is plain "claude" (subscription mode), skip injecting
  // ANTHROPIC_API_KEY — it would override the user's subscription auth and
  // cause "Credit balance is too low" errors if the API key has no credits.
  const isClaudeSubscription =
    agentCmd !== undefined &&
    inferAgentName(agentCmd) === 'claude' &&
    !/^(claude-api|anthropic)\//.test(agentCmd.trim());

  if (isClaudeSubscription) {
    delete merged.ANTHROPIC_API_KEY;
  }

  if (config.apiKeys) {
    for (const [provider, envVar] of Object.entries(keyMap)) {
      if (isClaudeSubscription && provider === 'anthropic') continue;
      const key = config.apiKeys[provider as keyof typeof config.apiKeys];
      if (key && !merged[envVar]) {
        merged[envVar] = key;
      }
    }
  }

  return merged;
}

function sanitizePathSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]+/g, '-');
}

function getClineConfigDir(cwd: string, provider: string, model: string): string {
  return join(
    cwd,
    '.hawkeye',
    'cline',
    `${sanitizePathSegment(provider)}-${sanitizePathSegment(model)}`,
  );
}

export function ensureClineProfile(agentCmd: string, cwd: string, env: NodeJS.ProcessEnv): string {
  const profile = parseClineProfile(agentCmd);
  if (!profile) {
    return agentCmd === 'cline' ? 'cline -y -a' : agentCmd;
  }

  const configDir = getClineConfigDir(cwd, profile.provider, profile.model);
  mkdirSync(configDir, { recursive: true });

  const providerEnvKey: Record<string, string | null> = {
    anthropic: 'ANTHROPIC_API_KEY',
    deepseek: 'DEEPSEEK_API_KEY',
    'openai-native': 'OPENAI_API_KEY',
    openai: 'OPENAI_API_KEY',
    ollama: null,
    lmstudio: null,
  };

  const config = loadConfig(cwd);
  const authArgs = ['auth', '--config', configDir];

  if (profile.provider === 'lmstudio') {
    authArgs.push(
      '-p',
      'openai',
      '-k',
      'local',
      '-m',
      profile.model,
      '-b',
      normalizeLmStudioUrl(config.drift?.lmstudioUrl || 'http://127.0.0.1:1234/v1'),
    );
  } else if (profile.provider === 'ollama') {
    const ollamaBase = `${(config.drift?.ollamaUrl || 'http://localhost:11434').replace(/\/+$/, '')}/v1`;
    authArgs.push('-p', 'openai', '-k', 'local', '-m', profile.model, '-b', ollamaBase);
  } else {
    const keyEnv = providerEnvKey[profile.provider] ?? null;
    const key = keyEnv ? env[keyEnv] : null;
    authArgs.push('-p', profile.provider, '-m', profile.model);
    if (key) {
      authArgs.push('-k', key);
    }
  }

  const auth = spawnSync('cline', authArgs, {
    cwd,
    env,
    encoding: 'utf-8',
    timeout: 30000,
  });

  if (auth.status !== 0) {
    const details =
      `${auth.stdout || ''}${auth.stderr || ''}`.trim() || 'Unknown Cline auth error.';
    throw new Error(`Cline setup failed for ${profile.provider}/${profile.model}: ${details}`);
  }

  return `cline --config ${configDir} -c ${cwd} -y -a`;
}
