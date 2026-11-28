// SPDX-License-Identifier: AGPL-3.0-only
import pg from 'pg';
import { config } from '../config/index.js';
import { CloudAiOrchestrator } from './orchestrator.js';
import { IAiOrchestrator, NoOpAiOrchestrator } from './types.js';

let activeOrchestrator: IAiOrchestrator = new NoOpAiOrchestrator();

export function initAiOrchestrator(pool?: pg.Pool): IAiOrchestrator {
  if (config.db.driver === 'postgres' && pool) {
    activeOrchestrator = new CloudAiOrchestrator(pool);
  } else {
    activeOrchestrator = new NoOpAiOrchestrator();
  }
  return activeOrchestrator;
}

export function getAiOrchestrator(): IAiOrchestrator {
  return activeOrchestrator;
}

export * from './types.js';
export * from './handoff.js';
export * from './orchestrator.js';
export * from './providers/index.js';
export * from './rag/chunker.js';
export * from './rag/ssrf-guard.js';
export * from './rag/retriever.js';

