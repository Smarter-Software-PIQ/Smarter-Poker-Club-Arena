/**
 * EVERY TOURNAMENT & DEALING RPC HAS AN EXPLICIT BULKHEAD PRIORITY (2027-01-01).
 *
 * When a new `.rpc('...')` is added to `ServerTableEngineDealing.ts`,
 * `TournamentManager.ts`, or `TournamentManagerBase.ts` without classifying it
 * in `eventDatabaseBulkhead.ts`, it silently falls through to `'normal'`
 * priority. On a contended tournament lane, a `'normal'` RPC parks behind
 * background sweeps and rebuy traffic — which previously starved blind-level
 * publication, balancer-board reads, final-table transitions, and H4H markers
 * while live tables waited.
 *
 * This law statically scans every literal `.rpc('...')` call in those three
 * files and requires every RPC name to be explicitly classified in:
 *   - `EVENT_DB_HIGH_PRIORITY_RPCS` (or `EVENT_DB_HIGH_PRIORITY_RPC_PREFIXES`)
 *   - `EVENT_DB_MIDHAND_PRIORITY_RPCS`
 *   - `EVENT_DB_KNOWN_NORMAL_RPCS`
 *
 * Adding a new RPC forces a conscious priority decision in the same PR.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  EVENT_DB_HIGH_PRIORITY_RPCS,
  EVENT_DB_HIGH_PRIORITY_RPC_PREFIXES,
  EVENT_DB_KNOWN_NORMAL_RPCS,
  EVENT_DB_MIDHAND_PRIORITY_RPCS,
} from './eventDatabaseBulkhead.js';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

const TARGET_FILES = [
  'server/src/engine/ServerTableEngineDealing.ts',
  'server/src/tournament/TournamentManager.ts',
  'server/src/tournament/TournamentManagerBase.ts',
] as const;

function extractLiteralRpcNames(source: string): string[] {
  const names = new Set<string>();
  const re = /\.rpc\(\s*(['"])([^'"]+)\1/g;
  for (const match of source.matchAll(re)) {
    names.add(match[2]);
  }
  return [...names].sort();
}

function isClassified(rpcName: string): boolean {
  if (EVENT_DB_HIGH_PRIORITY_RPCS.has(rpcName)) return true;
  if (EVENT_DB_MIDHAND_PRIORITY_RPCS.has(rpcName)) return true;
  if (EVENT_DB_KNOWN_NORMAL_RPCS.has(rpcName)) return true;
  return EVENT_DB_HIGH_PRIORITY_RPC_PREFIXES.some((prefix) => rpcName.startsWith(prefix));
}

describe('every tournament and dealing RPC has an explicit bulkhead priority', () => {
  it('classifies every .rpc(...) call in ServerTableEngineDealing, TournamentManager, and TournamentManagerBase', () => {
    const unclassified: Array<{ file: string; rpc: string }> = [];
    let totalDiscovered = 0;

    for (const relPath of TARGET_FILES) {
      const source = readFileSync(join(REPO, relPath), 'utf8');
      const rpcs = extractLiteralRpcNames(source);
      totalDiscovered += rpcs.length;
      for (const rpc of rpcs) {
        if (!isClassified(rpc)) {
          unclassified.push({ file: relPath, rpc });
        }
      }
    }

    expect(totalDiscovered).toBeGreaterThan(0);
    expect(
      unclassified,
      'Unclassified tournament/dealing RPCs found! Classify each in EVENT_DB_HIGH_PRIORITY_RPCS (if on a dealing or table-parking critical path), EVENT_DB_MIDHAND_PRIORITY_RPCS, or EVENT_DB_KNOWN_NORMAL_RPCS in server/src/services/supabase/eventDatabaseBulkhead.ts'
    ).toEqual([]);
  });

  it('keeps EVENT_DB_KNOWN_NORMAL_RPCS disjoint from high and midhand priority classifications', () => {
    const overlap: string[] = [];
    for (const rpc of EVENT_DB_KNOWN_NORMAL_RPCS) {
      if (
        EVENT_DB_HIGH_PRIORITY_RPCS.has(rpc) ||
        EVENT_DB_MIDHAND_PRIORITY_RPCS.has(rpc) ||
        EVENT_DB_HIGH_PRIORITY_RPC_PREFIXES.some((prefix) => rpc.startsWith(prefix))
      ) {
        overlap.push(rpc);
      }
    }
    expect(overlap).toEqual([]);
  });
});
