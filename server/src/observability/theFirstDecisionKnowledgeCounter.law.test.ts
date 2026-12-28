/**
 * LAW: every first decision of a Horse against an opponent at a table is counted by what the Horse held of the
 * platform's record, the count changes no decision, and the alert on blind first decisions cannot be silenced by
 * switching the shared memory off (shared memory swarm, worker shm-verify, 2026-12-27).
 *
 * Why: on Dec 27 a Horse held 0 hands of a player the platform held 20+ hands of at 55.0% of 81,819 first decisions,
 * and no counter or alert read it (docs/horse-root-causes.d/nothing-measured-what-a-horse-knew-at-its-first-decision.md).
 * The record core comes from the real producer (buildHorseDecisionRecordCore, the worker's own builder); the platform
 * count is typed in OpponentHudStore opponentKnowledgeHeldBySeat's shape ([seat, hands] pairs: that producer needs a
 * warm store and is pinned by aDecisionRecordSaysWhatThePlatformHeld.law.test.ts). Pinned:
 *   A  the classes: blind, thin, whole (95% or within 3 hands), new player, unmeasured;
 *   B  one count per table, Horse and opponent; another table, another Horse or a new occupant of a seat counts again;
 *      the held count is the shared record (`rk`) as soon as the record carries it, not the larger of the two;
 *   C  the set of pairs is bounded and a malformed input counts nothing and never throws;
 *   D  record only: the module is imported by no decision code, its call sites pass no result on, and the alert
 *      rule reads the counter gated by the expected-live gauge, which the constant sets.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildHorseDecisionRecordCore } from '../engine/HorseDecisionRecord.js';
import type { HorseDecision } from '../types.js';
import {
  FIRST_DECISION_PAIRS_KEPT,
  FirstDecisionKnowledgeTracker,
  SHARED_MEMORY_EXPECTED_LIVE,
  classifyFirstDecisionKnowledge,
  noteFirstDecisionKnowledge,
} from './firstDecisionKnowledge.js';

const SRC = resolve(__dirname, '..');
const ROOT = resolve(SRC, '../..');
const players = [
  { user_id: 'horse-a', seat: 1 },
  { user_id: 'player-x', seat: 2 },
  { user_id: 'player-y', seat: 5 },
];
const gs = (over: Record<string, unknown> = {}) => ({ gameVariant: 'plo4', players, ...over });
const decision = { action: 'fold', amount: 0, thinkTime: 0 } as unknown as HorseDecision;
// the worker's own record builder makes the core; `rk` is spread on as the worker will carry it (shm-store)
const record = (or: Array<[number, number]>, rk?: unknown) => ({
  ...buildHorseDecisionRecordCore(decision, { opponentRecords: or }),
  ...(rk ? { rk } : {}),
});

describe('the first-decision knowledge counter', () => {
  it('A: the classes', () => {
    expect(classifyFirstDecisionKnowledge(0, 649)).toBe('blind');
    expect(classifyFirstDecisionKnowledge(13, 649)).toBe('thin');
    expect(classifyFirstDecisionKnowledge(617, 649)).toBe('whole');
    expect(classifyFirstDecisionKnowledge(18, 21)).toBe('whole');
    expect(classifyFirstDecisionKnowledge(0, 12)).toBe('new_player');
    expect(classifyFirstDecisionKnowledge(5, undefined)).toBe('unmeasured');
    expect(classifyFirstDecisionKnowledge(5, 0)).toBe('unmeasured');
    // "whole" is the hands FILED for him (2026-12-28), never fewer than some: 40 of 40 filed, of 27,420 ever counted
    expect(classifyFirstDecisionKnowledge(40, 27_420, 40)).toBe('whole');
    expect(classifyFirstDecisionKnowledge(30, 27_420, 40)).toBe('thin');
    expect(classifyFirstDecisionKnowledge(0, 27_420, 0)).toBe('blind');
  });

  it('B: one count per table, Horse and opponent; the shared record decides once it is carried', () => {
    const t = new FirstDecisionKnowledgeTracker();
    const kh: Array<[number, number]> = [[2, 649], [5, 8]]; // prettier-ignore
    const first = t.note({ scope: 't1', heroId: 'horse-a', gameState: gs(), record: record([[2, 0], [5, 0]]), knowledgeHeld: kh }); // prettier-ignore
    expect(first).toEqual([
      { variant: 'plo4', format: 'cash', state: 'blind' },
      { variant: 'plo4', format: 'cash', state: 'new_player' },
    ]);
    // the same pair at the same table is not a first decision again, whatever it holds now
    expect(
      t.note({
        scope: 't1',
        heroId: 'horse-a',
        gameState: gs(),
        record: record([[2, 9]]),
        knowledgeHeld: kh,
      })
    ).toEqual([]);
    // another table, another Horse, a new occupant of the seat: each a first decision
    expect(
      t.note({
        scope: 't2',
        heroId: 'horse-a',
        gameState: gs(),
        record: record([[2, 0]]),
        knowledgeHeld: kh,
      })
    ).toHaveLength(1);
    expect(
      t.note({
        scope: 't1',
        heroId: 'horse-b',
        gameState: gs(),
        record: record([[2, 0]]),
        knowledgeHeld: kh,
      })
    ).toHaveLength(1);
    const moved = gs({ players: [players[0], { user_id: 'player-z', seat: 2 }] });
    expect(
      t.note({
        scope: 't1',
        heroId: 'horse-a',
        gameState: moved,
        record: record([[2, 0]]),
        knowledgeHeld: kh,
      })
    ).toHaveLength(1);
    // the shared record the worker received decides, even when the own view is larger or smaller
    const u = new FirstDecisionKnowledgeTracker();
    expect(
      u.note({
        scope: 't1',
        heroId: 'horse-a',
        gameState: gs({ gameMode: 'tournament' }),
        record: record([[2, 0]], [[2, 600, 49, 300]]),
        knowledgeHeld: kh,
      })
    ).toEqual([{ variant: 'plo4', format: 'tournament', state: 'whole' }]);
    expect(
      u.note({
        scope: 't9',
        heroId: 'horse-a',
        gameState: gs(),
        record: record([[2, 640]], [[2, -1, 0, 0]]),
        knowledgeHeld: kh,
      })
    ).toEqual([{ variant: 'plo4', format: 'cash', state: 'blind' }]);
    // a record that carries the shared record but does not list this seat was handed nothing of him
    expect(
      u.note({
        scope: 't7',
        heroId: 'horse-a',
        gameState: gs(),
        record: record([[2, 640]], [[5, 8, 0, 0]]),
        knowledgeHeld: kh,
      })
    ).toEqual([{ variant: 'plo4', format: 'cash', state: 'blind' }]);
    expect(
      u.note({
        scope: 't8',
        heroId: 'horse-a',
        gameState: gs({ gameVariant: 'badugi' }),
        record: record([[2, 1]]),
        knowledgeHeld: kh,
      })[0].variant
    ).toBe('other');
  });

  it('C: bounded, total', () => {
    const t = new FirstDecisionKnowledgeTracker(50);
    for (let i = 0; i < 500; i++)
      t.note({
        scope: `t${i}`,
        heroId: 'horse-a',
        gameState: gs(),
        record: record([[2, 0]]),
        knowledgeHeld: undefined,
      });
    expect(t.size).toBeLessThanOrEqual(50);
    expect(FIRST_DECISION_PAIRS_KEPT).toBeLessThanOrEqual(100_000);
    for (const bad of [undefined, null, 7, 'x', {}, { or: 'x' }, { or: [[2]] }, { or: [['a', 1]] }])
      expect(
        t.note({ scope: 't', heroId: 'h', gameState: gs(), record: bad, knowledgeHeld: 'x' })
      ).toEqual([]);
    expect(
      t.note({
        scope: undefined,
        heroId: 'h',
        gameState: gs(),
        record: record([[2, 0]]),
        knowledgeHeld: [],
      })
    ).toEqual([]);
    expect(() =>
      noteFirstDecisionKnowledge({
        scope: 't',
        heroId: 'h',
        gameState: null,
        record: null,
        knowledgeHeld: null,
      })
    ).not.toThrow();
  });

  it('D: record only, and the alert cannot be switched off with the memory', () => {
    const importers: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) {
          if (e.name !== 'node_modules') walk(p);
        } else if (
          e.name.endsWith('.ts') &&
          !e.name.endsWith('.test.ts') &&
          readFileSync(p, 'utf8').includes('firstDecisionKnowledge')
        )
          importers.push(p.slice(SRC.length + 1));
      }
    };
    walk(SRC);
    expect(importers.sort()).toEqual([
      'engine/ServerTableEngineTurns.ts',
      'lightning/LightningHorse.ts',
      'observability/engineInstruments.ts',
    ]);
    for (const f of ['engine/ServerTableEngineTurns.ts', 'lightning/LightningHorse.ts']) {
      const text = readFileSync(join(SRC, f), 'utf8');
      const calls = text.match(/[^\n]*noteFirstDecisionKnowledge\(\{/g) ?? [];
      expect(calls, f).toHaveLength(1);
      // a bare statement: nothing is assigned, returned or awaited from it
      expect(calls[0]?.trim(), f).toBe('noteFirstDecisionKnowledge({');
    }
    const self = readFileSync(join(SRC, 'observability/firstDecisionKnowledge.ts'), 'utf8');
    expect(self).not.toMatch(/from '\.\.\/(engine\/)?(HorseMind|HorseLogic|HorsePreflop)/);
    expect(self).toContain('horseSharedMemoryExpected.set(SHARED_MEMORY_EXPECTED_LIVE ? 1 : 0)');
    const rules = readFileSync(join(ROOT, 'infra/monitoring/alert-rules.yml'), 'utf8');
    const at = rules.indexOf('- alert: HorseFirstDecisionBlindToAKnownPlayer');
    expect(at).toBeGreaterThan(0);
    const rule = rules.slice(at, rules.indexOf('- alert:', at + 10));
    expect(rule).toContain('poker_horse_first_decision_knowledge_total{state="blind"}');
    expect(rule).toContain('max(poker_horse_shared_memory_expected) == 1');
    expect(rule).toContain('runbook: docs/runbooks/horse-shared-memory.md');
    expect(typeof SHARED_MEMORY_EXPECTED_LIVE).toBe('boolean');
  });
});
