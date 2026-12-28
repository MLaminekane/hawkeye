/** Sessions, settings and policies for the dashboard. */

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { dirname, join, resolve, sep } from 'node:path';
import {
  analyzeRootCause,
  createIncidentSnapshot,
  type RcaDriftSnapshot,
  type RcaEvent,
  type RcaSession,
  type Storage,
} from '@mklamine/hawkeye-core';
import type { GuardStore } from '@mklamine/hawkeye-core/protection';
import { generateCIReport } from '../commands/ci-report.js';
import { generatePdfBuffer } from '../commands/export.js';
import {
  getDefaultConfig,
  getDeveloperName,
  loadConfig,
  normalizeLmStudioUrl,
  PROVIDER_MODELS,
  type HawkeyeConfig,
} from '../config.js';
import { projectTrust, readProjectConfig } from '../guard.js';
import { loadPolicy, savePolicy, validatePolicy, type PolicyFile } from '../policy.js';
import type { Identity } from './access.js';
import {
  maskServers,
  maskSettings,
  unmaskServers,
  unmaskSettings,
  validateIngest,
  validateSettings,
} from './settings.js';

function readSettings(project: string): HawkeyeConfig {
  try {
    return loadConfig(project);
  } catch {
    return getDefaultConfig();
  }
}

function isInside(folder: string, file: string): boolean {
  const real = (path: string): string => {
    try {
      return realpathSync(path);
    } catch {
      // The file was deleted: its folder decides.
      return dirname(path) === path
        ? path
        : join(real(dirname(path)), path.slice(dirname(path).length));
    }
  };
  return real(file).startsWith(real(folder) + sep);
}

export async function handleApi(
  url: string,
  storage: Storage,
  res: ServerResponse,
  cwd: string,
): Promise<void> {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');

  try {
    // GET /api/info — returns which project this dashboard serves
    if (url === '/api/info') {
      res.writeHead(200);
      res.end(JSON.stringify({ dbPath: join(cwd, '.hawkeye', 'traces.db'), cwd }));
      return;
    }

    // GET /api/sessions?limit=N
    const sessionsMatch = url.match(/^\/api\/sessions(?:\?(.*))?$/);
    if (sessionsMatch && !url.includes('/api/sessions/')) {
      const params = new URLSearchParams(sessionsMatch[1] || '');
      const limit = parseInt(params.get('limit') || '50', 10);
      const result = storage.listSessions({ limit });
      if (result.ok) {
        // Compute live stats for recording sessions
        const sessions = result.value.map((s) => {
          if (s.status === 'recording') {
            const totals = storage.sessionTotals(s.id);
            s.total_actions = totals.actions;
            s.total_cost_usd = totals.costUsd;
          }
          return s;
        });
        res.writeHead(200);
        res.end(JSON.stringify(sessions));
      } else {
        res.writeHead(500);
        res.end(JSON.stringify({ error: result.error.message }));
      }
      return;
    }

    // GET /api/sessions/:id
    const sessionMatch = url.match(/^\/api\/sessions\/([^/]+)$/);
    if (sessionMatch) {
      const result = storage.getSession(sessionMatch[1]);
      if (result.ok && result.value) {
        const s = result.value;
        // For active sessions, compute live stats from events
        if (s.status === 'recording') {
          const totals = storage.sessionTotals(s.id);
          s.total_actions = totals.actions;
          s.total_cost_usd = totals.costUsd;
        }
        res.writeHead(200);
        res.end(JSON.stringify(s));
      } else {
        res.writeHead(404);
        res.end(JSON.stringify({ error: 'Session not found' }));
      }
      return;
    }

    // GET /api/sessions/:id/events
    const eventsMatch = url.match(/^\/api\/sessions\/([^/]+)\/events$/);
    if (eventsMatch) {
      const result = storage.getEvents(eventsMatch[1]);
      if (result.ok) {
        res.writeHead(200);
        res.end(JSON.stringify(result.value));
      } else {
        res.writeHead(500);
        res.end(JSON.stringify({ error: result.error.message }));
      }
      return;
    }

    // GET /api/sessions/:id/drift
    const driftMatch = url.match(/^\/api\/sessions\/([^/]+)\/drift$/);
    if (driftMatch) {
      const result = storage.getDriftSnapshots(driftMatch[1]);
      if (result.ok) {
        res.writeHead(200);
        res.end(JSON.stringify(result.value));
      } else {
        res.writeHead(500);
        res.end(JSON.stringify({ error: result.error.message }));
      }
      return;
    }

    // GET /api/sessions/:id/cost-by-file
    const costFileMatch = url.match(/^\/api\/sessions\/([^/]+)\/cost-by-file$/);
    if (costFileMatch) {
      const result = storage.getCostByFile(costFileMatch[1]);
      if (result.ok) {
        res.writeHead(200);
        res.end(JSON.stringify(result.value));
      } else {
        res.writeHead(500);
        res.end(JSON.stringify({ error: result.error.message }));
      }
      return;
    }

    // GET /api/sessions/:id/analyze
    const analyzeMatch = url.match(/^\/api\/sessions\/([^/]+)\/analyze$/);
    if (analyzeMatch) {
      const sResult = storage.getSession(analyzeMatch[1]);
      if (!sResult.ok || !sResult.value) {
        res.writeHead(404);
        res.end(JSON.stringify({ error: 'Session not found' }));
        return;
      }
      const sess = sResult.value;
      const evtsResult = storage.getEvents(sess.id);
      const driftsResult = storage.getDriftSnapshots(sess.id);
      const evts = evtsResult.ok ? evtsResult.value : [];
      const drifts = driftsResult.ok ? driftsResult.value : [];

      const rcaEvents: RcaEvent[] = evts.map((e) => ({
        id: e.id,
        sequence: e.sequence,
        timestamp: e.timestamp,
        type: e.type,
        data: typeof e.data === 'string' ? e.data : JSON.stringify(e.data),
        drift_score: e.drift_score ?? null,
        drift_flag: e.drift_flag ?? null,
        cost_usd: e.cost_usd ?? 0,
      }));

      const rcaSession: RcaSession = {
        id: sess.id,
        objective: sess.objective ?? '',
        agent: sess.agent ?? 'unknown',
        status: sess.status,
        started_at: sess.started_at,
        ended_at: sess.ended_at ?? null,
        total_cost_usd: sess.total_cost_usd ?? 0,
        final_drift_score: sess.final_drift_score ?? null,
      };

      const rcaDriftSnapshots: RcaDriftSnapshot[] = drifts.map((d) => ({
        score: d.score,
        flag: d.flag,
        reason: d.reason,
        created_at: d.created_at,
      }));

      try {
        const result = analyzeRootCause(rcaSession, rcaEvents, rcaDriftSnapshots);
        res.writeHead(200);
        res.end(JSON.stringify(result));
      } catch (err: unknown) {
        res.writeHead(500);
        res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Analysis failed' }));
      }
      return;
    }

    // GET /api/sessions/:id/ci-report
    const ciMatch = url.match(/^\/api\/sessions\/([^/]+)\/ci-report$/);
    if (ciMatch) {
      const sResult = storage.getSession(ciMatch[1]);
      if (!sResult.ok || !sResult.value) {
        res.writeHead(404);
        res.end(JSON.stringify({ error: 'Session not found' }));
        return;
      }
      const sess = sResult.value;
      try {
        const evResult = storage.getEvents(sess.id);
        const statsResult = storage.getSessionStats(sess.id);
        const driftResult = storage.getDriftSnapshots(sess.id);
        const violResult = storage.getViolations(sess.id);
        const costResult = storage.getCostByFile(sess.id);

        const report = generateCIReport({
          session: sess,
          events: evResult.ok ? evResult.value : [],
          stats: statsResult.ok
            ? statsResult.value
            : {
                total_events: 0,
                command_count: 0,
                file_count: 0,
                llm_count: 0,
                api_count: 0,
                git_count: 0,
                error_count: 0,
                guardrail_count: 0,
                total_cost_usd: 0,
                total_duration_ms: 0,
              },
          driftSnapshots: driftResult.ok ? driftResult.value : [],
          violations: violResult.ok ? violResult.value : [],
          costByFile: costResult.ok ? costResult.value : [],
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            markdown: report.markdown,
            risk: report.overallRisk,
            passed: report.passed,
            flags: report.flags,
            sensitiveFiles: report.sensitiveFiles,
            dangerousCommands: report.dangerousCommands,
            failedCommands: report.failedCommands,
          }),
        );
      } catch (err: unknown) {
        res.writeHead(500);
        res.end(
          JSON.stringify({
            error: err instanceof Error ? err.message : 'Report generation failed',
          }),
        );
      }
      return;
    }

    // GET /api/sessions/:id/export-pdf
    const pdfMatch = url.match(/^\/api\/sessions\/([^/]+)\/export-pdf$/);
    if (pdfMatch) {
      const sResult = storage.getSession(pdfMatch[1]);
      if (!sResult.ok || !sResult.value) {
        res.writeHead(404);
        res.end(JSON.stringify({ error: 'Session not found' }));
        return;
      }
      const sess = sResult.value;
      const evts = storage.getEvents(sess.id);
      const drifts = storage.getDriftSnapshots(sess.id);
      const costByFile = storage.getCostByFile(sess.id);
      generatePdfBuffer(
        sess,
        evts.ok ? evts.value : [],
        drifts.ok ? drifts.value : [],
        costByFile.ok ? costByFile.value : [],
      )
        .then((buf) => {
          res.setHeader('Content-Type', 'application/pdf');
          res.setHeader(
            'Content-Disposition',
            `attachment; filename="hawkeye-${sess.id.slice(0, 8)}.pdf"`,
          );
          res.writeHead(200);
          res.end(buf);
        })
        .catch((err) => {
          res.writeHead(500);
          res.end(JSON.stringify({ error: `PDF generation failed: ${String(err)}` }));
        });
      return;
    }

    // GET /api/settings, without the secrets
    if (url === '/api/settings') {
      res.writeHead(200);
      res.end(JSON.stringify(maskSettings(readSettings(cwd))));
      return;
    }

    // GET /api/providers
    if (url === '/api/providers') {
      res.writeHead(200);
      res.end(JSON.stringify(PROVIDER_MODELS));
      return;
    }

    // GET /api/providers/local — Fetch actual installed models from Ollama + LM Studio
    if (url === '/api/providers/local') {
      const localCfg = loadConfig(cwd);
      const result: Record<string, { available: boolean; models: string[]; url: string }> = {};

      // Ollama
      const ollamaUrl = localCfg?.drift?.ollamaUrl || 'http://localhost:11434';
      try {
        const resp = await fetch(`${ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(3000) });
        if (resp.ok) {
          const data = (await resp.json()) as { models?: Array<{ name: string; size?: number }> };
          // Cloud models first, then local sorted by size desc
          const all = data.models || [];
          const cloud = all.filter((m) => m.name.includes(':cloud'));
          const local = all
            .filter((m) => !m.name.includes(':cloud'))
            .sort((a, b) => (b.size || 0) - (a.size || 0));
          result.ollama = {
            available: true,
            models: [...cloud, ...local].map((m) => m.name),
            url: ollamaUrl,
          };
        } else {
          result.ollama = { available: false, models: [], url: ollamaUrl };
        }
      } catch {
        result.ollama = { available: false, models: [], url: ollamaUrl };
      }

      // LM Studio
      const lmUrl = normalizeLmStudioUrl(localCfg?.drift?.lmstudioUrl || 'http://localhost:1234');
      try {
        const resp = await fetch(`${lmUrl}/models`, { signal: AbortSignal.timeout(3000) });
        if (resp.ok) {
          const data = (await resp.json()) as { data?: Array<{ id: string }> };
          result.lmstudio = {
            available: true,
            models: (data.data || []).map((m) => m.id),
            url: lmUrl,
          };
        } else {
          result.lmstudio = { available: false, models: [], url: lmUrl };
        }
      } catch {
        result.lmstudio = { available: false, models: [], url: lmUrl };
      }

      res.writeHead(200);
      res.end(JSON.stringify(result));
      return;
    }

    // GET /api/policies — Load policies.yml
    if (url === '/api/policies') {
      const policy = loadPolicy(cwd);
      res.writeHead(200);
      res.end(JSON.stringify(policy || null));
      return;
    }

    // GET /api/compare?ids=id1,id2,id3
    const compareMatch = url.match(/^\/api\/compare\?(.*)$/);
    if (compareMatch) {
      const params = new URLSearchParams(compareMatch[1]);
      const ids = (params.get('ids') || '').split(',').filter(Boolean);
      if (ids.length < 2) {
        res.writeHead(400);
        res.end(JSON.stringify({ error: 'Need at least 2 session IDs (ids=id1,id2)' }));
        return;
      }
      const result = storage.compareSessions(ids);
      if (result.ok) {
        res.writeHead(200);
        res.end(JSON.stringify(result.value));
      } else {
        res.writeHead(500);
        res.end(JSON.stringify({ error: result.error.message }));
      }
      return;
    }

    // GET /api/stats — Global statistics
    if (url === '/api/stats') {
      const result = storage.getGlobalStats();
      if (result.ok) {
        res.writeHead(200);
        res.end(JSON.stringify(result.value));
      } else {
        res.writeHead(500);
        res.end(JSON.stringify({ error: result.error.message }));
      }
      return;
    }

    // GET /api/mcp-servers — List all MCP servers from .mcp.json
    if (url === '/api/mcp-servers') {
      const mcpPath = join(cwd, '.mcp.json');
      let servers: Record<string, unknown> = {};
      try {
        if (existsSync(mcpPath)) {
          const raw = JSON.parse(readFileSync(mcpPath, 'utf-8'));
          servers = (raw.mcpServers || {}) as Record<string, unknown>;
        }
      } catch {
        /* ignore */
      }
      res.writeHead(200);
      res.end(JSON.stringify(maskServers(servers as never)));
      return;
    }

    res.writeHead(404);
    res.end(JSON.stringify({ error: 'Not found' }));
  } catch (err) {
    res.writeHead(500);
    res.end(JSON.stringify({ error: String(err) }));
  }
}

export interface PostContext {
  project: string;
  store: GuardStore;
  who: Identity;
}

/** Changes. The caller checked the role, the origin and the size of the body. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function handlePostApi(
  url: string,
  payload: any,
  storage: Storage,
  res: ServerResponse,
  broadcast: (msg: Record<string, unknown>) => void,
  { project: cwd, store, who }: PostContext,
): void {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  try {
    // POST /api/ingest
    if (url === '/api/ingest') {
      const validationErr = validateIngest(payload);
      if (validationErr) {
        res.writeHead(400);
        res.end(JSON.stringify({ error: validationErr }));
        return;
      }
      const eventType = payload.event_type || payload.type || 'api_call';
      const data = payload.data || {};
      const costUsd = payload.cost_usd || 0;
      const durationMs = payload.duration_ms || 0;

      let sessionId = payload.session_id;

      // Auto-create session if not provided
      if (!sessionId) {
        sessionId = randomUUID();
        const sessionResult = storage.createSession({
          id: sessionId,
          objective: payload.objective || 'External Agent Session',
          startedAt: new Date(),
          status: 'recording',
          metadata: {
            agent: payload.agent || 'external',
            model: payload.model,
            workingDir: payload.working_dir || cwd,
            developer: payload.developer || getDeveloperName(),
          },
          totalCostUsd: 0,
          totalTokens: 0,
          totalActions: 0,
        });
        if (!sessionResult.ok) {
          res.writeHead(500);
          res.end(JSON.stringify({ error: 'Failed to create session' }));
          return;
        }
      }

      const eventId = randomUUID();

      const insertResult = storage.appendEvent({
        id: eventId,
        sessionId,
        timestamp: new Date(),
        type: eventType,
        data,
        durationMs,
        costUsd,
      });

      if (insertResult.ok) {
        res.writeHead(200);
        res.end(
          JSON.stringify({
            ok: true,
            session_id: sessionId,
            event_id: eventId,
          }),
        );
      } else {
        res.writeHead(500);
        res.end(JSON.stringify({ error: 'Failed to insert event' }));
      }
      return;
    }

    // POST /api/sessions/:id/end
    const endMatch = url.match(/^\/api\/sessions\/([^/]+)\/end$/);
    if (endMatch) {
      const status = payload.status || 'completed';
      const result = storage.endSession(endMatch[1], status);
      if (result.ok) {
        broadcast({ type: 'session_end', session: { id: endMatch[1], status } });
        res.writeHead(200);
        res.end(JSON.stringify({ ok: true }));
      } else {
        res.writeHead(500);
        res.end(JSON.stringify({ error: 'Failed to end session' }));
      }
      return;
    }

    // POST /api/sessions/:id/incident
    const incidentMatch = url.match(/^\/api\/sessions\/([^/]+)\/incident$/);
    if (incidentMatch) {
      const sResult = storage.getSession(incidentMatch[1]);
      if (!sResult.ok || !sResult.value) {
        res.writeHead(404);
        res.end(JSON.stringify({ error: 'Session not found' }));
        return;
      }
      const sess = sResult.value;
      const evtsResult = storage.getEvents(sess.id);
      const events = (evtsResult.ok ? evtsResult.value : []).map((e) => ({
        sequence: e.sequence,
        type: e.type,
        timestamp: e.timestamp,
        data: typeof e.data === 'string' ? e.data : JSON.stringify(e.data),
        cost_usd: e.cost_usd ?? 0,
      }));
      const driftResult = storage.getDriftSnapshots(sess.id);
      const drifts = driftResult.ok ? driftResult.value : [];
      const latestDrift = drifts[drifts.length - 1];

      const liveStats = storage.getSessionStats(sess.id);
      const stats = liveStats.ok ? liveStats.value : null;

      const incidentId = `inc_${Date.now().toString(36)}`;
      const incident = createIncidentSnapshot(
        incidentId,
        {
          sessionId: sess.id,
          objective: sess.objective ?? '',
          status: sess.status,
          driftScore: latestDrift?.score ?? sess.final_drift_score ?? null,
          driftFlag: latestDrift?.flag ?? null,
          driftReason: latestDrift?.reason ?? null,
          totalCost: stats?.total_cost_usd ?? sess.total_cost_usd ?? 0,
          totalActions: stats?.total_events ?? sess.total_actions ?? 0,
        },
        events,
        'manual',
      );

      storage.insertIncident({
        id: incident.id,
        sessionId: sess.id,
        triggeredAt: incident.triggeredAt,
        trigger: incident.trigger,
        severity: incident.severity,
        driftScore: incident.driftScore,
        driftFlag: incident.driftFlag,
        summary: incident.summary,
        snapshot: JSON.stringify(incident),
      });

      storage.pauseSession(sess.id);
      broadcast({ type: 'incident', sessionId: sess.id, incident });
      broadcast({ type: 'session_pause', sessionId: sess.id });

      res.writeHead(200);
      res.end(JSON.stringify(incident));
      return;
    }

    // POST /api/sessions/:id/fork
    const forkMatch = url.match(/^\/api\/sessions\/([^/]+)\/fork$/);
    if (forkMatch) {
      const upToSequence = payload.upToSequence;
      if (typeof upToSequence !== 'number') {
        res.writeHead(400);
        res.end(JSON.stringify({ error: 'upToSequence (number) required' }));
        return;
      }
      const result = storage.forkSession(forkMatch[1], upToSequence);
      if (result.ok) {
        res.writeHead(200);
        res.end(JSON.stringify({ ok: true, forkedSessionId: result.value }));
      } else {
        res.writeHead(500);
        res.end(JSON.stringify({ error: result.error?.message || 'Failed to fork session' }));
      }
      return;
    }

    // POST /api/sessions/:id/delete
    const deleteMatch = url.match(/^\/api\/sessions\/([^/]+)\/delete$/);
    if (deleteMatch) {
      const result = storage.deleteSession(deleteMatch[1]);
      if (result.ok) {
        broadcast({ type: 'session_end', session: { id: deleteMatch[1], status: 'deleted' } });
        res.writeHead(200);
        res.end(JSON.stringify({ ok: true }));
      } else {
        res.writeHead(500);
        res.end(JSON.stringify({ error: result.error?.message || 'Failed to delete session' }));
      }
      return;
    }

    // POST /api/revert — Revert a file change
    if (url === '/api/revert') {
      const eventId = payload.event_id;
      if (!eventId) {
        res.writeHead(400);
        res.end(JSON.stringify({ error: 'event_id required' }));
        return;
      }
      const lookup = storage.getEventById(String(eventId));
      const found = lookup.ok ? lookup.value : null;
      if (!found) {
        res.writeHead(404);
        res.end(JSON.stringify({ error: 'Event not found' }));
        return;
      }
      const data = JSON.parse(String(found.data || '{}'));
      const filePath = data.path;
      if (!filePath) {
        res.writeHead(400);
        res.end(JSON.stringify({ error: 'Event has no file path' }));
        return;
      }
      // The path comes from an agent: it must stay inside the project, links included.
      if (!isInside(cwd, resolve(cwd, String(filePath)))) {
        res.writeHead(403);
        res.end(JSON.stringify({ error: 'This file is outside the project' }));
        return;
      }
      store.append({
        kind: 'policy',
        actor: who.name,
        project: cwd,
        action: String(filePath),
        reason: 'File reverted from the dashboard',
      });

      // Strategy 1: For Edit events with contentBefore/contentAfter (old_string/new_string),
      // do a reverse string replacement in the current file
      const contentBefore = data.contentBefore;
      const contentAfter = data.contentAfter;
      if (contentBefore != null && contentAfter != null && existsSync(filePath)) {
        try {
          const current = readFileSync(filePath, 'utf-8');
          if (current.includes(contentAfter)) {
            writeFileSync(
              filePath,
              current.replace(contentAfter, () => contentBefore),
              'utf-8',
            );
            res.writeHead(200);
            res.end(JSON.stringify({ ok: true, path: filePath, method: 'reverse-edit' }));
            return;
          }
        } catch {
          /* fall through to git */
        }
      }

      // Strategy 2: Use git checkout to restore the file
      execFile('git', ['checkout', 'HEAD', '--', filePath], { cwd }, (err) => {
        if (err) {
          res.writeHead(500);
          res.end(JSON.stringify({ error: `Failed to revert: ${err.message}` }));
        } else {
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, path: filePath, method: 'git-checkout' }));
        }
      });
      return;
    }

    // POST /api/settings — Save configuration
    if (url === '/api/settings') {
      const settingsErr = validateSettings(payload);
      if (settingsErr) {
        res.writeHead(400);
        res.end(JSON.stringify({ error: settingsErr }));
        return;
      }
      const file = join(cwd, '.hawkeye', 'config.json');
      const config = unmaskSettings(payload as HawkeyeConfig, readSettings(cwd));
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      // Keys that this page does not know, such as `protection`, are kept.
      const next = { ...readProjectConfig(cwd), ...config };
      writeFileSync(file, JSON.stringify(next, null, 2), { mode: 0o600 });
      // An administrator just accepted these settings.
      const { needed, hash } = projectTrust(next as never, cwd);
      if (needed.length > 0) store.trust(cwd, hash, who.name);
      store.append({
        kind: 'policy',
        actor: who.name,
        project: cwd,
        reason: 'Settings saved from the dashboard',
      });
      res.writeHead(200);
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    // POST /api/mcp-servers — Save MCP servers to .mcp.json
    if (url === '/api/mcp-servers') {
      if (typeof payload !== 'object' || payload === null) {
        res.writeHead(400);
        res.end(JSON.stringify({ error: 'Payload must be a JSON object' }));
        return;
      }
      const mcpPath = join(cwd, '.mcp.json');
      let mcpConfig: { mcpServers: Record<string, unknown> } = { mcpServers: {} };
      try {
        if (existsSync(mcpPath)) {
          mcpConfig = JSON.parse(readFileSync(mcpPath, 'utf-8'));
          if (!mcpConfig.mcpServers) mcpConfig.mcpServers = {};
        }
      } catch {
        /* ignore */
      }
      const next = unmaskServers(payload, mcpConfig.mcpServers as never);
      // A null value removes the server.
      for (const [name, config] of Object.entries(next)) {
        if (config === null) {
          delete mcpConfig.mcpServers[name];
        } else {
          mcpConfig.mcpServers[name] = config;
        }
      }
      store.append({
        kind: 'policy',
        actor: who.name,
        project: cwd,
        action: '.mcp.json',
        reason: `MCP servers changed from the dashboard: ${Object.keys(next).join(', ')}`,
      });
      writeFileSync(mcpPath, JSON.stringify(mcpConfig, null, 2) + '\n', { mode: 0o600 });
      res.writeHead(200);
      res.end(JSON.stringify({ ok: true, servers: Object.keys(mcpConfig.mcpServers) }));
      return;
    }

    // POST /api/policies — Save policies.yml
    if (url === '/api/policies') {
      const policy = payload as PolicyFile;
      const errors = validatePolicy(policy);
      if (errors.length > 0) {
        res.writeHead(400);
        res.end(JSON.stringify({ error: 'Validation failed', errors }));
        return;
      }
      savePolicy(cwd, policy);
      store.append({
        kind: 'policy',
        actor: who.name,
        project: cwd,
        action: '.hawkeye/policies.yml',
        reason: 'Policy saved from the dashboard',
      });
      res.writeHead(200);
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    res.writeHead(404);
    res.end(JSON.stringify({ error: 'Not found' }));
  } catch (err) {
    res.writeHead(400);
    res.end(JSON.stringify({ error: `Invalid request: ${String(err)}` }));
  }
}
