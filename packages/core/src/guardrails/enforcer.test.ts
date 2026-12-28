import { describe, it, expect } from 'vitest';
import { createGuardrailEnforcer } from './enforcer.js';
import type { RuleSource } from '../protection/policy.js';
import type { TraceEvent } from '../types.js';

function makeEvent(overrides: Partial<TraceEvent> & Pick<TraceEvent, 'type' | 'data'>): TraceEvent {
  return {
    id: 'e1',
    sessionId: 's1',
    timestamp: new Date(),
    sequence: 1,
    durationMs: 0,
    ...overrides,
  };
}

const workingDir = '/home/user/project';

const rules: RuleSource[] = [
  {
    name: 'protected_files',
    type: 'file_protect',
    config: { paths: ['.env', '.env.*', '*.pem', '*.key'] },
    action: 'block',
  },
  {
    name: 'dangerous_commands',
    type: 'command_block',
    config: { patterns: ['rm -rf /', 'rm -rf ~', 'sudo rm', 'DROP TABLE'] },
    action: 'block',
  },
  {
    name: 'cost_limit',
    type: 'cost_limit',
    config: { maxUsdPerSession: 5.0, maxUsdPerHour: 2.0 },
    action: 'block',
  },
  {
    name: 'project_scope',
    type: 'directory_scope',
    config: { allowedDirs: ['.'], blockedDirs: ['/etc', '/usr'] },
    action: 'block',
  },
];

const file = (type: 'file_read' | 'file_write', path: string): TraceEvent =>
  makeEvent({
    type,
    data: { path, action: type === 'file_read' ? 'read' : 'write', sizeBytes: 50 },
  });

const command = (name: string, args: string[]): TraceEvent =>
  makeEvent({ type: 'command', data: { command: name, args, cwd: workingDir } });

describe('GuardrailEnforcer', () => {
  it('reports writes to .env files, without claiming to have blocked them', () => {
    const enforcer = createGuardrailEnforcer(rules, workingDir);
    const violations = enforcer.evaluate(file('file_write', '/home/user/project/.env'));
    expect(violations.length).toBeGreaterThan(0);
    expect(violations[0].ruleName).toBe('secret_write');
    expect(violations[0].actionTaken).toBe('logged');
  });

  it('reports reads of .env files', () => {
    const enforcer = createGuardrailEnforcer(rules, workingDir);
    const violations = enforcer.evaluate(file('file_read', '/home/user/project/.env'));
    expect(violations.length).toBeGreaterThan(0);
    expect(violations[0].ruleName).toBe('secret_read');
    expect(violations[0].severity).toBe('block');
    expect(violations[0].description).toContain('Reads');
  });

  it('reports reads of .pem and .key files', () => {
    const enforcer = createGuardrailEnforcer(rules, workingDir);
    for (const path of ['/home/user/project/server.pem', '/home/user/project/private.key']) {
      const violations = enforcer.evaluate(file('file_read', path));
      expect(violations.some((v) => v.ruleName === 'secret_read')).toBe(true);
    }
  });

  it('reports writes to .pem files', () => {
    const enforcer = createGuardrailEnforcer(rules, workingDir);
    const violations = enforcer.evaluate(file('file_write', '/home/user/project/cert.pem'));
    expect(violations.some((v) => v.ruleName === 'secret_write')).toBe(true);
  });

  it('reports a dangerous rm -rf / command', () => {
    const enforcer = createGuardrailEnforcer(rules, workingDir);
    const violations = enforcer.evaluate(command('rm', ['-rf', '/']));
    expect(violations.some((v) => v.ruleName === 'delete_critical')).toBe(true);
  });

  it('reports DROP TABLE commands', () => {
    const enforcer = createGuardrailEnforcer(rules, workingDir);
    const violations = enforcer.evaluate(command('psql', ['-c', 'DROP TABLE users;']));
    expect(violations.some((v) => v.ruleName === 'database_destruction')).toBe(true);
  });

  it('allows normal file writes in project dir', () => {
    const enforcer = createGuardrailEnforcer(rules, workingDir);
    expect(enforcer.evaluate(file('file_write', '/home/user/project/src/index.ts'))).toEqual([]);
  });

  it('allows normal commands', () => {
    const enforcer = createGuardrailEnforcer(rules, workingDir);
    expect(enforcer.evaluate(command('npm', ['install']))).toEqual([]);
  });

  it('reports file writes to /etc/', () => {
    const enforcer = createGuardrailEnforcer(rules, workingDir);
    const violations = enforcer.evaluate(file('file_write', '/etc/hosts'));
    expect(violations).toHaveLength(1);
    expect(violations[0].severity).toBe('block');
    expect(violations[0].description).toContain('/etc');
  });

  it('accepts a directory rule without allowed directories', () => {
    // The default configuration has only blockedDirs. This used to throw and lose every file event.
    const enforcer = createGuardrailEnforcer(
      [{ type: 'directory_scope', action: 'block', config: { blockedDirs: ['/etc'] } }],
      workingDir,
    );
    expect(enforcer.evaluate(file('file_write', '/home/user/project/a.ts'))).toEqual([]);
  });

  it('detects session cost limit exceeded', () => {
    const enforcer = createGuardrailEnforcer(rules, workingDir);
    const violation = enforcer.checkCostLimit(6.0, new Date());
    expect(violation).not.toBeNull();
    expect(violation?.ruleName).toBe('cost_limit');
  });

  it('allows costs within limit', () => {
    const enforcer = createGuardrailEnforcer(rules, workingDir);
    expect(enforcer.checkCostLimit(1.0, new Date())).toBeNull();
  });

  it('calls violation callbacks', () => {
    const enforcer = createGuardrailEnforcer(rules, workingDir);
    const violations: string[] = [];
    enforcer.onViolation((v) => violations.push(v.ruleName));
    enforcer.evaluate(file('file_write', '/home/user/project/.env'));
    expect(violations.length).toBeGreaterThan(0);
  });
});
