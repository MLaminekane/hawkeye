/**
 * Swarm conflict detection — identifies file conflicts between agents.
 */

import type { FileConflict, SwarmAgent } from './types.js';

/**
 * Detect file conflicts between agents that have completed their work.
 * Compares the lists of files each agent modified.
 */
export function detectConflicts(agents: SwarmAgent[]): FileConflict[] {
  const fileMap = new Map<string, string[]>();

  for (const agent of agents) {
    if (!agent.filesChanged) continue;
    for (const file of agent.filesChanged) {
      const existing = fileMap.get(file) || [];
      existing.push(agent.name);
      fileMap.set(file, existing);
    }
  }

  const conflicts: FileConflict[] = [];
  for (const [path, agentNames] of fileMap) {
    if (agentNames.length > 1) {
      conflicts.push({
        path,
        agents: agentNames,
        type: 'both_modified',
        resolved: false,
      });
    }
  }

  return conflicts.sort((a, b) => b.agents.length - a.agents.length);
}

/**
 * Suggest a merge order that minimizes conflicts.
 * Agents with fewer conflicts should merge first.
 */
export function suggestMergeOrder(agents: SwarmAgent[], conflicts: FileConflict[]): string[] {
  const conflictCount = new Map<string, number>();

  for (const agent of agents) {
    conflictCount.set(agent.name, 0);
  }

  for (const conflict of conflicts) {
    for (const agentName of conflict.agents) {
      conflictCount.set(agentName, (conflictCount.get(agentName) || 0) + 1);
    }
  }

  return agents
    .map((a) => a.name)
    .sort((a, b) => (conflictCount.get(a) || 0) - (conflictCount.get(b) || 0));
}
