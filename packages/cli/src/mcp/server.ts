import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Storage, EventType } from '@mklamine/hawkeye-core';
import { analyzeRootCause, extractMemories } from '@mklamine/hawkeye-core';
import type { MemoryItem } from '@mklamine/hawkeye-core';
import { loadConfig, getDefaultConfig } from '../config.js';
import type { GuardrailRuleSetting, HawkeyeConfig } from '../config.js';

/**
 * Create and configure the Hawkeye MCP server.
 * Exposes session/event/drift/guardrail data as MCP tools and resources.
 *
 * Two categories of tools:
 * 1. Observability — query sessions, events, drift, stats, violations
 * 2. Agent-facing — check_drift, check_cost, check_guardrail, log_event, get_objective
 */
export function createMcpServer(storage: Storage, cwd?: string): McpServer {
  const workingDir = cwd || process.cwd();

  const server = new McpServer({
    name: 'hawkeye',
    version: '0.1.0',
  });

  // ─── Observability Tools ─────────────────────────────────────

  server.tool(
    'list_sessions',
    'List recorded AI agent sessions. Returns session IDs, objectives, status, cost, and timestamps.',
    {
      limit: z.number().optional().describe('Maximum number of sessions to return (default 50)'),
      status: z
        .string()
        .optional()
        .describe('Filter by status: recording, paused, completed, aborted'),
    },
    async ({ limit, status }) => {
      const result = storage.listSessions({ limit: limit ?? 50, status });
      if (!result.ok) {
        return {
          content: [{ type: 'text' as const, text: `Error: ${result.error.message}` }],
          isError: true,
        };
      }
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(result.value, null, 2) }],
      };
    },
  );

  server.tool(
    'get_session',
    'Get details of a single session by ID (supports prefix matching with 4+ characters). Use status "recording" to find the current active session.',
    {
      sessionId: z.string().describe('Session ID or prefix (min 4 chars)'),
    },
    async ({ sessionId }) => {
      const session = resolveSession(storage, sessionId);
      if (!session) {
        return {
          content: [{ type: 'text' as const, text: `Session not found: ${sessionId}` }],
          isError: true,
        };
      }
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(session, null, 2) }],
      };
    },
  );

  server.tool(
    'get_session_events',
    'Get events (actions) recorded in a session. Events include commands, file changes, LLM calls, git operations, errors, etc.',
    {
      sessionId: z.string().describe('Session ID or prefix'),
      type: z
        .string()
        .optional()
        .describe(
          'Filter by event type: command, file_read, file_write, file_delete, file_rename, api_call, llm_call, decision, error, git_commit, git_checkout, git_push, git_pull, git_merge, guardrail_trigger, guardrail_block, drift_alert',
        ),
      limit: z.number().optional().describe('Maximum number of events to return'),
    },
    async ({ sessionId, type, limit }) => {
      const session = resolveSession(storage, sessionId);
      if (!session) {
        return {
          content: [{ type: 'text' as const, text: `Session not found: ${sessionId}` }],
          isError: true,
        };
      }
      const result = storage.getEvents(session.id, {
        type: type as EventType | undefined,
        limit,
      });
      if (!result.ok) {
        return {
          content: [{ type: 'text' as const, text: `Error: ${result.error.message}` }],
          isError: true,
        };
      }
      const events = result.value.map((e) => ({
        ...e,
        data: tryParseJson(e.data),
      }));
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(events, null, 2) }],
      };
    },
  );

  server.tool(
    'get_session_stats',
    'Get detailed statistics for a session: event counts by type, total cost, total duration.',
    {
      sessionId: z.string().describe('Session ID or prefix'),
    },
    async ({ sessionId }) => {
      const session = resolveSession(storage, sessionId);
      if (!session) {
        return {
          content: [{ type: 'text' as const, text: `Session not found: ${sessionId}` }],
          isError: true,
        };
      }
      const result = storage.getSessionStats(session.id);
      if (!result.ok) {
        return {
          content: [{ type: 'text' as const, text: `Error: ${result.error.message}` }],
          isError: true,
        };
      }
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(result.value, null, 2) }],
      };
    },
  );

  server.tool(
    'compare_sessions',
    'Compare multiple sessions side by side: stats, duration, files changed, and top cost files.',
    {
      sessionIds: z
        .array(z.string())
        .min(2)
        .describe('Array of session IDs to compare (minimum 2)'),
    },
    async ({ sessionIds }) => {
      const result = storage.compareSessions(sessionIds);
      if (!result.ok) {
        return {
          content: [{ type: 'text' as const, text: `Error: ${result.error.message}` }],
          isError: true,
        };
      }
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(result.value, null, 2) }],
      };
    },
  );

  server.tool(
    'get_violations',
    'Get guardrail violations for a session. Violations occur when the agent triggers safety rules (file protection, command blocking, cost limits, etc.).',
    {
      sessionId: z.string().describe('Session ID or prefix'),
    },
    async ({ sessionId }) => {
      const session = resolveSession(storage, sessionId);
      if (!session) {
        return {
          content: [{ type: 'text' as const, text: `Session not found: ${sessionId}` }],
          isError: true,
        };
      }
      const result = storage.getViolations(session.id);
      if (!result.ok) {
        return {
          content: [{ type: 'text' as const, text: `Error: ${result.error.message}` }],
          isError: true,
        };
      }
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(result.value, null, 2) }],
      };
    },
  );

  // ─── Agent-Facing Tools (Game Changers) ──────────────────────

  server.tool(
    'check_drift',
    'Check the current drift score for a session. Drift score ranges from 0 (completely off-track) to 100 (perfectly on-track). Thresholds: ok (70-100), warning (40-69), critical (0-39). Use this to self-monitor whether you are staying aligned with the original objective.',
    {
      sessionId: z
        .string()
        .optional()
        .describe('Session ID or prefix. If omitted, uses the most recent active session.'),
    },
    async ({ sessionId }) => {
      const session = sessionId ? resolveSession(storage, sessionId) : findActiveSession(storage);

      if (!session) {
        return {
          content: [
            { type: 'text' as const, text: 'No active session found. Start a recording first.' },
          ],
          isError: true,
        };
      }

      const driftResult = storage.getDriftSnapshots(session.id);
      const snapshots = driftResult.ok ? driftResult.value : [];
      const latest = snapshots[snapshots.length - 1];

      // Load thresholds from config
      const config = loadConfigSafe(workingDir);

      const response = {
        session_id: session.id,
        objective: session.objective,
        status: session.status,
        current_drift_score: session.final_drift_score ?? latest?.score ?? null,
        drift_flag: latest?.flag ?? 'unknown',
        drift_reason: latest?.reason ?? null,
        total_checks: snapshots.length,
        thresholds: {
          ok: `>= ${config.drift.warningThreshold}`,
          warning: `${config.drift.criticalThreshold} - ${config.drift.warningThreshold - 1}`,
          critical: `< ${config.drift.criticalThreshold}`,
        },
        recommendation:
          latest?.flag === 'critical'
            ? 'CRITICAL: You have drifted significantly from the objective. Re-read the objective and realign your actions.'
            : latest?.flag === 'warning'
              ? 'WARNING: You are starting to drift. Consider whether your current actions serve the original objective.'
              : 'You are on track.',
      };

      return {
        content: [{ type: 'text' as const, text: JSON.stringify(response, null, 2) }],
      };
    },
  );

  server.tool(
    'get_objective',
    'Recall the original objective of a session. Use this as an anti-drift anchor — when you feel uncertain about your direction, call this to re-ground yourself.',
    {
      sessionId: z
        .string()
        .optional()
        .describe('Session ID or prefix. If omitted, uses the most recent active session.'),
    },
    async ({ sessionId }) => {
      const session = sessionId ? resolveSession(storage, sessionId) : findActiveSession(storage);

      if (!session) {
        return {
          content: [{ type: 'text' as const, text: 'No active session found.' }],
          isError: true,
        };
      }

      const response = {
        session_id: session.id,
        objective: session.objective,
        agent: session.agent,
        started_at: session.started_at,
        status: session.status,
        actions_so_far: session.total_actions,
        cost_so_far_usd: session.total_cost_usd,
        drift_score: session.final_drift_score,
      };

      return {
        content: [{ type: 'text' as const, text: JSON.stringify(response, null, 2) }],
      };
    },
  );

  server.tool(
    'check_cost',
    'Check real-time cost and token usage for a session. Use this for budget awareness — know how much you have spent and whether you are approaching limits.',
    {
      sessionId: z
        .string()
        .optional()
        .describe('Session ID or prefix. If omitted, uses the most recent active session.'),
    },
    async ({ sessionId }) => {
      const session = sessionId ? resolveSession(storage, sessionId) : findActiveSession(storage);

      if (!session) {
        return {
          content: [{ type: 'text' as const, text: 'No active session found.' }],
          isError: true,
        };
      }

      // Compute live cost from events for recording sessions
      let totalCost = session.total_cost_usd;
      let totalTokens = session.total_tokens;
      let totalActions = session.total_actions;

      if (session.status === 'recording' || session.status === 'paused') {
        const eventsResult = storage.getEvents(session.id);
        if (eventsResult.ok) {
          totalCost = eventsResult.value.reduce((sum, e) => sum + e.cost_usd, 0);
          totalTokens = eventsResult.value.reduce((sum, e) => {
            const d = tryParseJson(e.data);
            return (
              sum +
              (d && typeof d === 'object' && 'totalTokens' in d
                ? (d as { totalTokens: number }).totalTokens
                : 0)
            );
          }, 0);
          totalActions = eventsResult.value.length;
        }
      }

      // Check cost limits from config
      const config = loadConfigSafe(workingDir);
      const costRule = config.guardrails.find(
        (r: GuardrailRuleSetting) => r.type === 'cost_limit' && r.enabled,
      );
      const tokenRule = config.guardrails.find(
        (r: GuardrailRuleSetting) => r.type === 'token_limit' && r.enabled,
      );

      const costLimit = costRule?.config?.maxUsdPerSession as number | undefined;
      const tokenLimit = tokenRule?.config?.maxTokensPerSession as number | undefined;

      const elapsedMs = Date.now() - new Date(session.started_at).getTime();
      const elapsedHrs = elapsedMs / 3600000;
      const costPerHour = elapsedHrs > 0 ? totalCost / elapsedHrs : 0;
      const costPerAction = totalActions > 0 ? totalCost / totalActions : 0;

      const response = {
        session_id: session.id,
        total_cost_usd: Number(totalCost.toFixed(6)),
        total_tokens: totalTokens,
        total_actions: totalActions,
        cost_per_action_usd: Number(costPerAction.toFixed(6)),
        cost_per_hour_usd: Number(costPerHour.toFixed(4)),
        elapsed_minutes: Math.round(elapsedMs / 60000),
        limits: {
          cost_limit_usd: costLimit ?? null,
          cost_remaining_usd: costLimit ? Number((costLimit - totalCost).toFixed(4)) : null,
          cost_pct_used: costLimit ? Number(((totalCost / costLimit) * 100).toFixed(1)) : null,
          token_limit: tokenLimit ?? null,
          tokens_remaining: tokenLimit ? tokenLimit - totalTokens : null,
        },
        warning:
          costLimit && totalCost / costLimit > 0.8
            ? `You have used ${((totalCost / costLimit) * 100).toFixed(0)}% of your cost budget.`
            : null,
      };

      return {
        content: [{ type: 'text' as const, text: JSON.stringify(response, null, 2) }],
      };
    },
  );

  server.tool(
    'check_guardrail',
    'Pre-check if an action would be allowed by Hawkeye guardrails before attempting it. Supports checking commands, file paths, and network hosts.',
    {
      action_type: z
        .enum(['command', 'file_write', 'file_read', 'file_delete', 'network'])
        .describe('The type of action to check'),
      target: z
        .string()
        .describe(
          'The target to check. For commands: the full command string. For files: the file path. For network: the hostname.',
        ),
    },
    async ({ action_type, target }) => {
      const config = loadConfigSafe(workingDir);
      const enabledRules = config.guardrails.filter((r: GuardrailRuleSetting) => r.enabled);
      const violations: Array<{ rule: string; type: string; severity: string; reason: string }> =
        [];

      for (const rule of enabledRules) {
        if (action_type === 'command' && rule.type === 'command_block') {
          const patterns = (rule.config.patterns || []) as string[];
          for (const pattern of patterns) {
            if (matchesPattern(target, pattern)) {
              violations.push({
                rule: rule.name,
                type: 'command_block',
                severity: rule.action,
                reason: `Command "${target}" matches blocked pattern "${pattern}"`,
              });
            }
          }
        }

        if (action_type === 'command' && rule.type === 'review_gate') {
          const patterns = (rule.config.patterns || []) as string[];
          for (const pattern of patterns) {
            if (matchesPattern(target, pattern)) {
              violations.push({
                rule: rule.name,
                type: 'review_gate',
                severity: 'block',
                reason: `Command "${target}" requires human approval (matches "${pattern}")`,
              });
            }
          }
        }

        if (
          (action_type === 'file_write' ||
            action_type === 'file_read' ||
            action_type === 'file_delete') &&
          rule.type === 'file_protect'
        ) {
          const paths = (rule.config.paths || []) as string[];
          for (const pattern of paths) {
            if (matchesGlob(target, pattern)) {
              violations.push({
                rule: rule.name,
                type: 'file_protect',
                severity: rule.action,
                reason: `File "${target}" matches protected pattern "${pattern}"`,
              });
            }
          }
        }

        if (
          (action_type === 'file_write' ||
            action_type === 'file_read' ||
            action_type === 'file_delete') &&
          rule.type === 'directory_scope'
        ) {
          const blockedDirs = (rule.config.blockedDirs || []) as string[];
          for (const dir of blockedDirs) {
            const resolved = dir.replace('~', process.env.HOME || '');
            if (target.startsWith(resolved)) {
              violations.push({
                rule: rule.name,
                type: 'directory_scope',
                severity: rule.action,
                reason: `File "${target}" is in blocked directory "${dir}"`,
              });
            }
          }
        }

        if (action_type === 'network' && rule.type === 'network_lock') {
          const blockedHosts = (rule.config.blockedHosts || []) as string[];
          const allowedHosts = (rule.config.allowedHosts || []) as string[];

          for (const pattern of blockedHosts) {
            if (target === pattern || target.endsWith('.' + pattern)) {
              violations.push({
                rule: rule.name,
                type: 'network_lock',
                severity: rule.action,
                reason: `Host "${target}" is in the blocklist (matched "${pattern}")`,
              });
            }
          }

          if (allowedHosts.length > 0) {
            const isAllowed = allowedHosts.some((p) => target === p || target.endsWith('.' + p));
            if (!isAllowed) {
              violations.push({
                rule: rule.name,
                type: 'network_lock',
                severity: rule.action,
                reason: `Host "${target}" is not in the allowlist`,
              });
            }
          }
        }
      }

      const allowed = violations.filter((v) => v.severity === 'block').length === 0;

      const response = {
        action_type,
        target,
        allowed,
        violations,
        summary: allowed
          ? violations.length > 0
            ? `Action is allowed but has ${violations.length} warning(s).`
            : 'Action is allowed. No guardrail rules triggered.'
          : `Action BLOCKED by ${violations.filter((v) => v.severity === 'block').length} rule(s).`,
      };

      return {
        content: [{ type: 'text' as const, text: JSON.stringify(response, null, 2) }],
      };
    },
  );

  server.tool(
    'list_changes',
    'Get a summary of all files modified in a session — useful for reviewing what has been changed so far.',
    {
      sessionId: z
        .string()
        .optional()
        .describe('Session ID or prefix. If omitted, uses the most recent active session.'),
    },
    async ({ sessionId }) => {
      const session = sessionId ? resolveSession(storage, sessionId) : findActiveSession(storage);

      if (!session) {
        return {
          content: [{ type: 'text' as const, text: 'No active session found.' }],
          isError: true,
        };
      }

      const eventsResult = storage.getEvents(session.id);
      if (!eventsResult.ok) {
        return {
          content: [{ type: 'text' as const, text: `Error: ${eventsResult.error.message}` }],
          isError: true,
        };
      }

      const fileEvents = eventsResult.value.filter(
        (e) => e.type === 'file_write' || e.type === 'file_delete' || e.type === 'file_rename',
      );

      const fileMap = new Map<
        string,
        { action: string; count: number; linesAdded: number; linesRemoved: number }
      >();

      for (const e of fileEvents) {
        const data = tryParseJson(e.data) as Record<string, unknown> | null;
        if (!data) continue;
        const path = (data.path || data.oldPath || 'unknown') as string;
        const existing = fileMap.get(path) || {
          action: e.type,
          count: 0,
          linesAdded: 0,
          linesRemoved: 0,
        };
        existing.count++;
        existing.action = e.type;
        existing.linesAdded += (data.linesAdded as number) || 0;
        existing.linesRemoved += (data.linesRemoved as number) || 0;
        fileMap.set(path, existing);
      }

      const files = [...fileMap.entries()]
        .map(([path, info]) => ({
          path,
          action: info.action,
          edit_count: info.count,
          lines_added: info.linesAdded,
          lines_removed: info.linesRemoved,
        }))
        .sort((a, b) => b.edit_count - a.edit_count);

      // Also get cost by file
      const costResult = storage.getCostByFile(session.id);
      const costMap = new Map<string, number>();
      if (costResult.ok) {
        for (const c of costResult.value) {
          costMap.set(c.path, c.cost);
        }
      }

      const response = {
        session_id: session.id,
        total_files_changed: files.length,
        files: files.map((f) => ({
          ...f,
          cost_usd: costMap.get(f.path) ?? 0,
        })),
      };

      return {
        content: [{ type: 'text' as const, text: JSON.stringify(response, null, 2) }],
      };
    },
  );

  server.tool(
    'analyze_root_cause',
    'Perform root cause analysis on a session to identify the primary error, causal chain, error patterns, drift analysis, and actionable fix suggestions. Fast heuristic analysis — no LLM needed.',
    {
      sessionId: z
        .string()
        .optional()
        .describe('Session ID or prefix. If omitted, analyzes the most recent completed session.'),
    },
    async ({ sessionId }) => {
      let session;
      if (sessionId) {
        session = resolveSession(storage, sessionId);
      } else {
        const completedResult = storage.listSessions({ limit: 1, status: 'completed' });
        session =
          completedResult.ok && completedResult.value.length > 0 ? completedResult.value[0] : null;
        if (!session) session = findActiveSession(storage);
      }

      if (!session) {
        return {
          content: [{ type: 'text' as const, text: 'No session found.' }],
          isError: true,
        };
      }

      const eventsResult = storage.getEvents(session.id);
      const events = eventsResult.ok ? eventsResult.value : [];
      const driftResult = storage.getDriftSnapshots(session.id);
      const driftSnapshots = driftResult.ok ? driftResult.value : [];

      const rcaEvents = events.map((e) => ({
        id: e.id,
        sequence: e.sequence,
        timestamp: e.timestamp,
        type: e.type,
        data: e.data,
        drift_score: e.drift_score,
        drift_flag: e.drift_flag,
        cost_usd: e.cost_usd,
      }));

      const rcaSession = {
        id: session.id,
        objective: session.objective || '',
        agent: session.agent || '',
        status: session.status,
        started_at: session.started_at,
        ended_at: session.ended_at,
        total_cost_usd: session.total_cost_usd,
        final_drift_score: session.final_drift_score,
      };

      const result = analyzeRootCause(rcaSession, rcaEvents, driftSnapshots);

      return {
        content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
      };
    },
  );

  // ─── Memory helper ───

  function loadOrExtractMemories(session: {
    id: string;
    objective: string;
    agent: string | null;
    status: string;
    started_at: string;
    ended_at: string | null;
  }): MemoryItem[] {
    const cached = storage.getMemoryItems(session.id);
    if (cached.ok && cached.value && cached.value.length > 0) {
      return cached.value.map((r) => ({
        id: r.id,
        sessionId: r.session_id,
        sequence: r.sequence,
        timestamp: r.timestamp,
        category: r.category as MemoryItem['category'],
        key: r.key,
        content: r.content,
        evidence: r.evidence,
        confidence: r.confidence as MemoryItem['confidence'],
        supersedes: r.supersedes ?? undefined,
        contradicts: r.contradicts ?? undefined,
      }));
    }

    const eventsResult = storage.getEvents(session.id);
    const events = (eventsResult.ok ? eventsResult.value : []).map((e) => ({
      id: e.id,
      sequence: e.sequence,
      timestamp: e.timestamp,
      type: e.type,
      data: e.data,
      drift_score: e.drift_score,
      cost_usd: e.cost_usd,
    }));

    const memSession = {
      id: session.id,
      objective: session.objective,
      agent: session.agent,
      status: session.status,
      started_at: session.started_at,
      ended_at: session.ended_at,
    };
    const memories = extractMemories(memSession, events);

    storage.upsertMemoryItems(
      session.id,
      memories.map((m) => ({
        id: m.id,
        session_id: m.sessionId,
        sequence: m.sequence,
        timestamp: m.timestamp,
        category: m.category,
        key: m.key,
        content: m.content,
        evidence: m.evidence,
        confidence: m.confidence,
        supersedes: m.supersedes ?? null,
        contradicts: m.contradicts ?? null,
      })),
    );

    return memories;
  }

  server.tool(
    'get_error_summary',
    'Get a summary of errors in a session — recurring patterns, failure rate, last error, and commands that failed. Use this to quickly understand what went wrong.',
    {
      sessionId: z
        .string()
        .optional()
        .describe('Session ID or prefix. If omitted, uses the most recent active session.'),
    },
    async ({ sessionId }) => {
      const session = sessionId ? resolveSession(storage, sessionId) : findActiveSession(storage);

      if (!session) {
        return {
          content: [{ type: 'text' as const, text: 'No session found.' }],
          isError: true,
        };
      }

      const eventsResult = storage.getEvents(session.id);
      if (!eventsResult.ok) {
        return {
          content: [{ type: 'text' as const, text: `Error: ${eventsResult.error.message}` }],
          isError: true,
        };
      }

      const events = eventsResult.value;
      const errorEvents = events.filter((e) => e.type === 'error');
      const commandEvents = events.filter((e) => e.type === 'command');

      // Failed commands (exitCode !== 0)
      const failedCommands: Array<{ command: string; exitCode: number; timestamp: string }> = [];
      for (const e of commandEvents) {
        const data = tryParseJson(e.data) as Record<string, unknown> | null;
        if (data && data.exitCode && data.exitCode !== 0) {
          failedCommands.push({
            command:
              `${data.command || ''} ${Array.isArray(data.args) ? (data.args as string[]).join(' ') : ''}`.trim(),
            exitCode: data.exitCode as number,
            timestamp: e.timestamp,
          });
        }
      }

      // Error patterns (group by message prefix)
      const errorPatterns = new Map<string, number>();
      const errorMessages: Array<{ message: string; timestamp: string }> = [];
      for (const e of errorEvents) {
        const data = tryParseJson(e.data) as Record<string, unknown> | null;
        const msg = (data?.message || data?.description || 'Unknown error') as string;
        errorMessages.push({ message: msg, timestamp: e.timestamp });
        // Group by first 60 chars
        const key = msg.slice(0, 60);
        errorPatterns.set(key, (errorPatterns.get(key) || 0) + 1);
      }

      const totalActions = events.length;
      const errorRate = totalActions > 0 ? errorEvents.length / totalActions : 0;
      const failureRate =
        commandEvents.length > 0 ? failedCommands.length / commandEvents.length : 0;

      const response = {
        session_id: session.id,
        total_errors: errorEvents.length,
        total_failed_commands: failedCommands.length,
        error_rate: `${(errorRate * 100).toFixed(1)}% of all actions`,
        command_failure_rate: `${(failureRate * 100).toFixed(1)}% of commands`,
        recurring_patterns: [...errorPatterns.entries()]
          .filter(([, count]) => count > 1)
          .sort((a, b) => b[1] - a[1])
          .map(([pattern, count]) => ({ pattern, occurrences: count })),
        last_error: errorMessages.length > 0 ? errorMessages[errorMessages.length - 1] : null,
        recent_failed_commands: failedCommands.slice(-5),
        assessment:
          errorEvents.length === 0 && failedCommands.length === 0
            ? 'Clean session — no errors or failed commands.'
            : errorRate > 0.2
              ? 'High error rate — consider investigating recurring patterns.'
              : failedCommands.length > 3
                ? 'Multiple command failures — check environment setup or dependencies.'
                : 'Some errors occurred but within normal range.',
      };

      return {
        content: [{ type: 'text' as const, text: JSON.stringify(response, null, 2) }],
      };
    },
  );

  server.tool(
    'search_events',
    'Search for events by keyword across all sessions. Useful for debugging cross-session issues — find all occurrences of a file, command, error message, etc.',
    {
      query: z.string().describe('Search keyword (searched in event data JSON)'),
      type: z
        .string()
        .optional()
        .describe('Filter by event type (command, file_write, error, llm_call, etc.)'),
      limit: z.number().optional().describe('Maximum results (default 20)'),
    },
    async ({ query, type, limit }) => {
      const maxResults = limit ?? 20;
      const sessionsResult = storage.listSessions({ limit: 100 });
      if (!sessionsResult.ok) {
        return {
          content: [{ type: 'text' as const, text: `Error: ${sessionsResult.error.message}` }],
          isError: true,
        };
      }

      const matches: Array<{
        session_id: string;
        session_objective: string;
        event_id: string;
        event_type: string;
        timestamp: string;
        snippet: string;
      }> = [];

      const lowerQuery = query.toLowerCase();

      for (const sess of sessionsResult.value) {
        if (matches.length >= maxResults) break;

        const eventsResult = storage.getEvents(sess.id, {
          type: type as EventType | undefined,
        });
        if (!eventsResult.ok) continue;

        for (const e of eventsResult.value) {
          if (matches.length >= maxResults) break;

          const dataStr = e.data.toLowerCase();
          if (dataStr.includes(lowerQuery)) {
            // Extract a snippet around the match
            const idx = dataStr.indexOf(lowerQuery);
            const start = Math.max(0, idx - 40);
            const end = Math.min(dataStr.length, idx + query.length + 40);
            const snippet = e.data.slice(start, end).replace(/\n/g, ' ');

            matches.push({
              session_id: sess.id.slice(0, 8),
              session_objective: sess.objective,
              event_id: e.id,
              event_type: e.type,
              timestamp: e.timestamp,
              snippet: (start > 0 ? '…' : '') + snippet + (end < e.data.length ? '…' : ''),
            });
          }
        }
      }

      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify(
              {
                query,
                total_matches: matches.length,
                matches,
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  // ─── Resources ───────────────────────────────────────────────

  server.resource(
    'sessions_list',
    'hawkeye://sessions',
    {
      description: 'All recorded Hawkeye sessions',
      mimeType: 'application/json',
    },
    async () => {
      const result = storage.listSessions({ limit: 100 });
      return {
        contents: [
          {
            uri: 'hawkeye://sessions',
            mimeType: 'application/json',
            text: JSON.stringify(result.ok ? result.value : [], null, 2),
          },
        ],
      };
    },
  );

  server.resource(
    'session_detail',
    'hawkeye://session/{id}',
    {
      description: 'Single session with its recent events',
      mimeType: 'application/json',
    },
    async (uri) => {
      const id = uri.pathname.split('/').pop() || '';
      const sessionResult = storage.getSession(id);
      const eventsResult = storage.getEvents(id, { limit: 50 });

      const data = {
        session: sessionResult.ok ? sessionResult.value : null,
        events: eventsResult.ok
          ? eventsResult.value.map((e) => ({ ...e, data: tryParseJson(e.data) }))
          : [],
      };

      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(data, null, 2),
          },
        ],
      };
    },
  );

  server.resource(
    'active_session',
    'hawkeye://active',
    {
      description: 'The currently active (recording) session with live stats',
      mimeType: 'application/json',
    },
    async () => {
      const session = findActiveSession(storage);
      if (!session) {
        return {
          contents: [
            {
              uri: 'hawkeye://active',
              mimeType: 'application/json',
              text: JSON.stringify({ active: false, session: null }, null, 2),
            },
          ],
        };
      }

      const statsResult = storage.getSessionStats(session.id);
      const driftResult = storage.getDriftSnapshots(session.id);
      const latestDrift = driftResult.ok ? driftResult.value[driftResult.value.length - 1] : null;

      return {
        contents: [
          {
            uri: 'hawkeye://active',
            mimeType: 'application/json',
            text: JSON.stringify(
              {
                active: true,
                session,
                stats: statsResult.ok ? statsResult.value : null,
                drift: latestDrift,
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  return server;
}

// ─── Helpers ─────────────────────────────────────────────────

function tryParseJson(str: string): unknown {
  try {
    return JSON.parse(str);
  } catch {
    return str;
  }
}

function resolveSession(storage: Storage, sessionId: string) {
  const result = storage.getSession(sessionId);
  return result.ok ? result.value : null;
}

function findActiveSession(storage: Storage) {
  const result = storage.listSessions({ limit: 1, status: 'recording' });
  if (result.ok && result.value.length > 0) return result.value[0];

  // Fallback to paused
  const pausedResult = storage.listSessions({ limit: 1, status: 'paused' });
  if (pausedResult.ok && pausedResult.value.length > 0) return pausedResult.value[0];

  return null;
}

function loadConfigSafe(cwd: string) {
  try {
    if (existsSync(join(cwd, '.hawkeye', 'config.json'))) {
      return loadConfig(cwd);
    }
  } catch {}
  // Return minimal defaults
  return {
    drift: { warningThreshold: 60, criticalThreshold: 30 },
    guardrails: [] as GuardrailRuleSetting[],
  };
}

function loadFullConfigSafe(cwd: string): HawkeyeConfig {
  try {
    if (existsSync(join(cwd, '.hawkeye', 'config.json'))) {
      return loadConfig(cwd);
    }
  } catch {}
  return getDefaultConfig();
}

function matchesPattern(command: string, pattern: string): boolean {
  if (pattern.includes('*')) {
    const regex = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    return new RegExp(regex, 'i').test(command);
  }
  return command.toLowerCase().includes(pattern.toLowerCase());
}

function shortenPath(p: string): string {
  const parts = p.split('/');
  if (parts.length <= 3) return p;
  return '…/' + parts.slice(-3).join('/');
}

function matchesGlob(filePath: string, pattern: string): boolean {
  const regex = pattern
    .replace(/\./g, '\\.')
    .replace(/\*\*/g, '{{GLOBSTAR}}')
    .replace(/\*/g, '[^/]*')
    .replace(/\{\{GLOBSTAR\}\}/g, '.*');
  return new RegExp(`(^|/)${regex}$`).test(filePath);
}
