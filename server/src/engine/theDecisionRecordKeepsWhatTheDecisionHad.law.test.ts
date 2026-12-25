/**
 * LAW: a Horse decision's record keeps WHAT THE DECISION HAD, and those fields are record only.
 *
 * Why (PLO lead-23 worker reraise22, 2026-12-18): after the December 13 host change the decision workers went from 8
 * to 4, the 4 ms tournament utility clock stopped three times as many evaluations, the option shadow stage skipped
 * three times as many decisions for its budget, and the equity load governor's scale was recorded nowhere. Whether a
 * decision ran with the opponent's record, with a stopped evaluation or with a smaller equity sample could only be
 * estimated from daily counters with no game and no hand. The record now keeps, per decision:
 *   or  [seat, hands]: how many hands of each live opponent the deciding worker's memory held;
 *   cs  the utility evaluations a budget stopped (`<site>:<reason>`);
 *   gs  the equity governor scale, when under 1;
 *   sk  1 when the acted decision ran past the shadow stage's acted budget (its shadow evaluations were skipped);
 *   w   the decision-worker shard that owns the table.
 * Nothing reads any of them to decide: they are built after the decision is final and are in no decision input.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  HORSE_DECISION_BUDGET_STOP_REASONS,
  HORSE_DECISION_BUDGET_STOP_SITES,
  HORSE_DECISION_OPPONENT_RECORD_HANDS_MAX,
  HORSE_DECISION_OPPONENT_RECORDS_MAX,
  HORSE_DECISION_SHADOW_ACTED_BUDGET_MS,
  buildHorseDecisionRecordCore,
  horseDecisionRecordEntry,
} from './HorseDecisionRecord.js';
import { OPTION_SHADOW_STAGE_ACTED_BUDGET_MS } from './HorseOptionShadowStage.js';
import { scaleForLoopDelay } from './EquityLoadGovernor.js';
import { opponentRecordSizesBySeat } from './horseDecision/workerRuntime.js';
import { HorseMind } from './HorseMind.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import type { HorseDecision } from '../types.js';

const SRC = resolve(__dirname, '..');
const read = (rel: string): string => readFileSync(join(SRC, rel), 'utf8');
const decision = (extra: Record<string, unknown> = {}): HorseDecision =>
  ({ action: 'call', amount: 10, thinkTime: 1000, ...extra }) as unknown as HorseDecision;
const node = (extra: Record<string, unknown> = {}) => ({
  seat: 2,
  actionOrdinal: 7,
  executed: 'call',
  decided: 'call',
  ...extra,
});

describe("a Horse decision's record keeps what the decision had", () => {
  it('a decision with nothing to say records nothing new (the record is what it was)', () => {
    const core = buildHorseDecisionRecordCore(decision());
    expect(core).toEqual({ r: 'reference' });
    expect(buildHorseDecisionRecordCore(decision(), { governorScale: 1, computeMs: 12 })).toEqual({
      r: 'reference',
    });
    expect(horseDecisionRecordEntry(core, node())).toEqual({
      o: 7,
      s: 2,
      a: 'call',
      r: 'reference',
    });
  });

  it('the worker core keeps the opponent record sizes, the budget stops, a governor scale under 1 and the shadow skip', () => {
    const core = buildHorseDecisionRecordCore(
      decision({
        jointPolicy: { utilityUnavailableReason: 'operation_budget' },
        omahaVariantPolicy: { utilityUnavailableReason: 'work_budget' },
        remainingVariantPolicy: { utilityUnavailableReason: 'candidate_settlement' },
      }),
      {
        opponentRecords: [
          [1, 0],
          [4, 353.9],
          [6, 12],
        ],
        governorScale: 0.6,
        computeMs: OPTION_SHADOW_STAGE_ACTED_BUDGET_MS + 0.5,
      }
    );
    expect(core).toEqual({
      r: 'reference',
      or: [
        [1, 0],
        [4, 353],
        [6, 12],
      ],
      cs: ['phase13:operation_budget', 'omaha_variant:work_budget'],
      gs: 0.6,
      sk: 1,
    });
    // the stored entry carries them through its own cleaning, and the table engine adds the worker shard
    expect(horseDecisionRecordEntry(core, node({ workerShard: 3 }))).toEqual({
      o: 7,
      s: 2,
      a: 'call',
      r: 'reference',
      or: [
        [1, 0],
        [4, 353],
        [6, 12],
      ],
      cs: ['phase13:operation_budget', 'omaha_variant:work_budget'],
      gs: 0.6,
      sk: 1,
      w: 3,
    });
  });

  it('holds seats and counts from a closed set only: a person id, a card, a bad seat, an unknown stop or a bad scale is not kept', () => {
    const person = '11111111-2222-4333-8444-555555555555';
    const core = buildHorseDecisionRecordCore(decision(), {
      opponentRecords: [
        [person, 40],
        [3, 'many'],
        [3, 5],
        [3, 9],
        [99, 5],
        [-1, 5],
        [5, -2],
        [6, Number.POSITIVE_INFINITY],
        [7, 5e12],
        'AsKd',
      ],
      governorScale: 1.4,
      computeMs: Number.NaN,
    });
    expect(core).toEqual({
      r: 'reference',
      or: [
        [3, 5],
        [7, HORSE_DECISION_OPPONENT_RECORD_HANDS_MAX],
      ],
    });
    const stored = horseDecisionRecordEntry(
      {
        r: 'reference',
        or: [[person, 1]],
        cs: ['phase13:AsKd', person, 'phase13:work_budget'],
        gs: 0,
        sk: 2,
      },
      node({ workerShard: 'shard-3' })
    );
    expect(stored).toEqual({ o: 7, s: 2, a: 'call', r: 'reference', cs: ['phase13:work_budget'] });
    expect(JSON.stringify([core, stored])).not.toContain(person);
    const many = Array.from({ length: 40 }, (_, seat) => [seat % 16, seat]);
    expect(
      buildHorseDecisionRecordCore(decision(), { opponentRecords: many }).or?.length
    ).toBeLessThanOrEqual(HORSE_DECISION_OPPONENT_RECORDS_MAX);
    for (const junk of [null, 3, 'x', {}, [[1]], [[1, 2, 3]]])
      expect(buildHorseDecisionRecordCore(decision(), { opponentRecords: junk })).toEqual({
        r: 'reference',
      });
  });

  it('the budget stop labels are the closed product of sites and reasons', () => {
    for (const site of HORSE_DECISION_BUDGET_STOP_SITES)
      for (const reason of HORSE_DECISION_BUDGET_STOP_REASONS) {
        const stored = horseDecisionRecordEntry(
          { r: 'reference', cs: [`${site}:${reason}`] },
          node()
        );
        expect(stored?.cs).toEqual([`${site}:${reason}`]);
      }
    expect(HORSE_DECISION_BUDGET_STOP_REASONS).toContain('operation_budget');
    // the reason the 4 ms clock gives is the one the tournament utility returns
    expect(read('engine/HorseTournamentUtility.ts')).toContain(
      "unavailableReason: 'operation_budget'"
    );
  });

  it("the shadow skip threshold is the option shadow stage's acted budget", () => {
    expect(HORSE_DECISION_SHADOW_ACTED_BUDGET_MS).toBe(OPTION_SHADOW_STAGE_ACTED_BUDGET_MS);
    expect(
      buildHorseDecisionRecordCore(decision(), { computeMs: OPTION_SHADOW_STAGE_ACTED_BUDGET_MS })
        .sk
    ).toBeUndefined();
  });

  it("the opponent record read is a plain read of the worker's memory: no telemetry, no random draw, no write, hero and folded seats left out", () => {
    enableBrainTelemetry();
    HorseMind.reset();
    drainFires();
    const random = Math.random;
    let draws = 0;
    Math.random = () => {
      draws++;
      return 0.5;
    };
    try {
      const request = {
        player: { user_id: 'hero' },
        gameState: {
          players: [
            { user_id: 'hero', seat: 1 },
            { user_id: 'unknown-opponent', seat: 2 },
            { user_id: 'folded', seat: 3, is_folded: true },
            { user_id: 'away', seat: 4, is_sitting_out: true },
            null,
            { seat: 5 },
          ],
        },
      };
      expect(opponentRecordSizesBySeat(request)).toEqual([[2, 0]]);
      // WITH THE DEALT CENSUS (2026-12-25): a sat-out seat that was dealt in is still in the hand and is counted; a
      // seat that was not dealt is not (docs/horse-root-causes.d/a-dealt-opponent-who-sat-out-was-left-out-of-the-count.md)
      expect(
        opponentRecordSizesBySeat({
          ...request,
          gameState: { ...request.gameState, dealtSeatIds: [1, 3, 4] },
        })
      ).toEqual([[4, 0]]);
      expect(opponentRecordSizesBySeat({})).toEqual([]);
      expect(opponentRecordSizesBySeat({ player: null, gameState: { players: 'x' } })).toEqual([]);
      expect(HorseMind.getStats('unknown-opponent')).toBeUndefined();
    } finally {
      Math.random = random;
    }
    expect(draws).toBe(0);
    expect(drainFires()).toEqual([]);
  });

  it('record only: the worker builds these after its decision is final, and no decision input or key names them', () => {
    const runtime = read('engine/horseDecision/workerRuntime.ts');
    const reads = [...runtime.matchAll(/opponentRecordSizesBySeat\(request\)/g)].map(
      (m) => m.index
    );
    const second = runtime.indexOf('private executeDeep(');
    // The fast look reads the opponent records inside the Horse's own view: once for its record, once kept with its read
    // frame. The second look decides on that frame, so its record carries the kept ones. Until 2026-12-22 this law asked
    // both builds to read them afresh; the second look runs outside every view, so it stored the worker's process mind
    // (up to 231,000 hands of a Horse; docs/horse-root-causes.d/a-horses-opponent-count-falls-inside-a-boot.md).
    expect(reads).toHaveLength(2);
    expect(second).toBeGreaterThan(0);
    for (const at of reads) expect(at).toBeLessThan(second);
    expect(runtime.indexOf('opponentRecords: retained.opponentRecords,')).toBeGreaterThan(second);
    // both reads come after the decision was captured, the record's own after it was timed
    const captured = runtime.indexOf('captured = run.value;');
    const timed = runtime.indexOf('const computeMs = Math.max(0, this.deps.now() - startedAt);');
    expect(captured).toBeGreaterThan(0);
    expect(timed).toBeGreaterThan(captured);
    expect(reads[0]).toBeGreaterThan(captured);
    expect(reads[1]).toBeGreaterThan(timed);
    // the decision brain, its memory, the decision key and the snapshot protocol never name the reader or the fields
    for (const file of [
      'engine/HorseLogic.ts',
      'engine/HorseMind.ts',
      'engine/horseDecision/protocol.ts',
    ]) {
      const text = read(file);
      expect(text, file).not.toContain('opponentRecordSizesBySeat');
      expect(text, file).not.toContain('pendingWorkerShard');
    }
    // the table engine reads the shard after the decision key is built, and only hands it to the record
    const turns = read('engine/ServerTableEngineTurns.ts');
    const key = turns.indexOf(
      'decisionSnapshot.decisionKey = buildHorseDecisionKey(decisionSnapshot);'
    );
    const shard = turns.indexOf('? horseDecisionShard(decisionSnapshot.fence, laneWorkers)');
    expect(key).toBeGreaterThan(0);
    expect(shard).toBeGreaterThan(key);
    expect(turns.split('pendingWorkerShard').length - 1).toBe(4);
    expect(turns.split('laneWorkers').length - 1).toBe(5);
    expect(turns).toContain('workerShard: pendingWorkerShard,');
  });

  it('the governor scale is kept for every step under 1 the governor can return', () => {
    const kept = new Set<number>();
    for (const delay of [0, 39, 40, 119, 120, 299, 300, 999, 1000, 5000, Number.NaN]) {
      const scale = scaleForLoopDelay(delay);
      const gs = buildHorseDecisionRecordCore(decision(), { governorScale: scale }).gs;
      if (scale < 1) {
        expect(gs).toBe(scale);
        kept.add(scale);
      } else expect(gs).toBeUndefined();
    }
    expect(kept.size).toBe(4);
    // the worker hands the record the scale its decision ran at
    const runtime = read('engine/horseDecision/workerRuntime.ts');
    expect(runtime).toContain('governorScale = run.scale;');
  });
});
