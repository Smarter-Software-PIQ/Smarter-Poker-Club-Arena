/**
 * LAW: A TURN CALL THE PEOPLE-MEASURED SHARE ADDS NEEDS THE BETTOR'S OWN SHOWN BETS (PLO/NLH Strategy lane lead-25 worker
 * plo28 2026-12-24, omahaPeoplePriorTurnAddNeedsHisOwnShownBets, default OFF, read `=== true`).
 *
 * omahaFacingBetPriorIsPeopleMeasured turns heads-up turn folds into calls on a share measured on people's shown bets and
 * applies it to every bettor. On the known-card control (Horse-only hands, Dec 16-22 2026) the 104 turn calls it added
 * held equity .295 against a price of .311 and realised -27.4 +/- 7.0 bb each, while its 172 added river calls earned
 * +14.1 +/- 7.0 (docs/horse-root-causes.d/the-pooled-people-share-added-turn-calls-against-bettors-it-had-no-record-of.md).
 * The laws, on real turn decisions through the engine's own decide:
 *  - with no record of the bettor (the floor case) every turn call the share adds returns to the fold before the share,
 *    and nothing else changes: on the turn that is the river-only treatment;
 *  - with his own shown turn bets at the count, the added call goes on exactly as with the option off; under the count
 *    it does not; the count is the share's own record weight, not a new number;
 *  - one owner per decision: where this option refuses, the two-street option is not asked and writes nothing;
 *  - parent off, off, explicitly false and tournaments change nothing; identity never enters.
 */
import { describe, expect, it } from 'vitest';
import { enableBrainTelemetry, withDecisionFireScope } from './BrainTelemetry.js';
import { seedFastRandom } from './HorseEval.js';
import type { HorseDecision } from '../types.js';
import { HorseLogic } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { AIR4, AIR5, shownHandOf } from './HorseBettorRecord.test-support.js';
import { omahaBetReadLearn, omahaBetReadReset } from './HorseOmahaBetRead.js';
import {
  OMAHA_PEOPLE_PRIOR_RECORD_BETS,
  omahaPeoplePriorTurnAddIsCarriedByHisRecord,
} from './HorseOmahaFacingBetPeoplePrior.js';
import {
  FLOP_CAP_MODS,
  flopCapDecide,
  flopCapKey,
} from './HorseOmahaFlopPressureCap.test-support.js';
import {
  loadPeoplePriorTurnNodes,
  type PeoplePriorTurnNode,
} from './HorseOmahaPeoplePriorTurnTwoStreet.test-support.js';

const OPTION = 'omahaPeoplePriorTurnAddNeedsHisOwnShownBets';
const TWO_STREET = 'omahaPeoplePriorTurnCallIsPricedOverTwoStreets';
const PARENT = 'omahaFacingBetPriorIsPeopleMeasured';
const KEPT = 'omaha_people_prior_turn_add_own_record_kept';
const REFUSED = 'omaha_people_prior_turn_add_own_record_refused';
const TWO_KEPT = 'omaha_people_prior_turn_call_two_street_kept';
const TWO_REFUSED = 'omaha_people_prior_turn_call_two_street_refused';
const PARENT_CHANGED = 'omaha_people_prior_changed';
const act = (k: string) => k.split(':')[0];
const NOW = Date.UTC(2026, 11, 22, 12);

/** The engine's decide with opponent memory ON and the bettor's record as installed (the store is not reset here). */
function decideWithRecord(n: PeoplePriorTurnNode, opts: Record<string, unknown>) {
  enableBrainTelemetry();
  const r = withDecisionFireScope(() => {
    HorseMind.reset();
    seedFastRandom(1);
    return HorseLogic.decide(
      structuredClone(n.player),
      structuredClone(n.gs),
      'grinder' as never,
      FLOP_CAP_MODS as never,
      { ...n.opts, ...opts, mind: true, telemetry: true, decisionTimeMs: NOW } as never
    ) as HorseDecision;
  });
  return { decision: r.value, fired: r.fired };
}
/** `count` shown turn bets of air by the bettor, at every size the record keeps a cell for. */
function installAirRecord(n: PeoplePriorTurnNode, count: number): void {
  omahaBetReadReset();
  const five = (n.player.cards ?? []).length === 5;
  const bettor = n.gs.players.find((p) => p.seat === n.bettorSeat)!.user_id;
  for (const frac of [0.3, 0.55, 0.9, 1.3])
    for (let i = 0; i < count; i++)
      omahaBetReadLearn(
        shownHandOf(`h-${frac}-${i}`, five ? 'plo5' : 'plo4', bettor, five ? AIR5 : AIR4, {
          street: 'turn',
          frac,
          atMs: NOW - 1000 * (i + 1),
        })
      );
}

describe('LAW: a turn call the people-measured share adds needs the bettor own shown bets', () => {
  const nodes = loadPeoplePriorTurnNodes();
  const run = (n: PeoplePriorTurnNode, opts: Record<string, unknown>) =>
    flopCapDecide(n.player, n.gs, { ...n.opts, ...opts }, 1, true);
  const runs = nodes.map((n) => {
    const off = run(n, {});
    const on = run(n, { [OPTION]: true });
    const parentOff = run(n, { [PARENT]: false });
    return {
      n,
      off,
      on,
      parentOff,
      added:
        act(flopCapKey(off.decision)) === 'call' &&
        act(flopCapKey(parentOff.decision)) === 'fold' &&
        off.fired.has(PARENT_CHANGED),
    };
  });
  const added = runs.filter((r) => r.added);

  it('the count is the share own record weight, and the test of it reads nothing else', () => {
    expect(OMAHA_PEOPLE_PRIOR_RECORD_BETS).toBe(8);
    expect(omahaPeoplePriorTurnAddIsCarriedByHisRecord(0)).toBe(false);
    expect(omahaPeoplePriorTurnAddIsCarriedByHisRecord(7)).toBe(false);
    expect(omahaPeoplePriorTurnAddIsCarriedByHisRecord(8)).toBe(true);
    expect(omahaPeoplePriorTurnAddIsCarriedByHisRecord(500)).toBe(true);
    expect(omahaPeoplePriorTurnAddIsCarriedByHisRecord(Number.NaN)).toBe(false);
  });

  it('floor case, no record of the bettor: every added turn call returns to the fold before the share, nothing else moves', () => {
    expect(added.length).toBeGreaterThanOrEqual(40);
    for (const r of runs) {
      if (r.added) {
        expect(flopCapKey(r.on.decision), r.n.k).toBe(flopCapKey(r.parentOff.decision));
        expect(r.on.fired.has(REFUSED), r.n.k).toBe(true);
        expect(r.on.fired.has(KEPT), r.n.k).toBe(false);
        expect(r.on.fired.has(PARENT_CHANGED), r.n.k).toBe(false);
      } else {
        expect(flopCapKey(r.on.decision), r.n.k).toBe(flopCapKey(r.off.decision));
        expect(r.on.fired.has(REFUSED) || r.on.fired.has(KEPT), r.n.k).toBe(false);
      }
      expect(r.off.fired.has(REFUSED) || r.off.fired.has(KEPT), r.n.k).toBe(false);
    }
  });

  it('one owner per decision: where it refuses, the two-street option is not asked', () => {
    for (const r of added) {
      const both = run(r.n, { [OPTION]: true, [TWO_STREET]: true });
      expect(flopCapKey(both.decision), r.n.k).toBe(flopCapKey(r.parentOff.decision));
      expect(both.fired.has(REFUSED), r.n.k).toBe(true);
      expect(both.fired.has(TWO_KEPT) || both.fired.has(TWO_REFUSED), r.n.k).toBe(false);
    }
  });

  it('his own shown turn bets at the count carry the call; under the count they do not', () => {
    let carried = 0;
    let asked = 0;
    for (const r of added.slice(0, 24)) {
      const n = r.n;
      installAirRecord(n, OMAHA_PEOPLE_PRIOR_RECORD_BETS);
      const off = decideWithRecord(n, {});
      const on = decideWithRecord(n, { [OPTION]: true });
      installAirRecord(n, 3);
      const offThin = decideWithRecord(n, {});
      const onThin = decideWithRecord(n, { [OPTION]: true });
      omahaBetReadReset();
      // whatever the option says, a kept call is the option-off decision and a refusal is never a call
      if (on.fired.has(KEPT)) {
        expect(flopCapKey(on.decision), n.k).toBe(flopCapKey(off.decision));
        carried++;
      }
      if (on.fired.has(REFUSED)) expect(act(flopCapKey(on.decision)), n.k).not.toBe('call');
      if (onThin.fired.has(KEPT) || onThin.fired.has(REFUSED)) {
        asked++;
        // three shown bets are under the count: the pooled cell alone never adds the call
        expect(onThin.fired.has(KEPT), n.k).toBe(false);
        expect(act(flopCapKey(onThin.decision)), n.k).not.toBe('call');
        expect(act(flopCapKey(offThin.decision)), n.k).toBe('call');
      }
    }
    expect(carried).toBeGreaterThanOrEqual(5);
    expect(asked).toBeGreaterThanOrEqual(5);
  }, 240_000);

  it('with the parent off, explicitly false, or in a tournament: nothing changes and nothing fires', () => {
    for (const r of runs) {
      const alone = run(r.n, { [PARENT]: false, [OPTION]: true });
      expect(flopCapKey(alone.decision), r.n.k).toBe(flopCapKey(r.parentOff.decision));
      expect(alone.fired.has(KEPT) || alone.fired.has(REFUSED), r.n.k).toBe(false);
      const no = run(r.n, { [OPTION]: false });
      expect(flopCapKey(no.decision), r.n.k).toBe(flopCapKey(r.off.decision));
    }
    for (const r of added) {
      const trn = { ...r.n, gs: { ...r.n.gs, gameMode: 'tournament' } as typeof r.n.gs };
      const a = run(trn, {});
      const b = run(trn, { [OPTION]: true });
      expect(flopCapKey(b.decision), r.n.k).toBe(flopCapKey(a.decision));
      expect(b.fired.has(KEPT) || b.fired.has(REFUSED), r.n.k).toBe(false);
    }
  });

  it('identity never enters: another id with no record, or the bettor flagged a Horse or a person, decides the same', () => {
    for (const r of added) {
      const n = r.n;
      for (const flag of [true, false]) {
        const gs = {
          ...n.gs,
          players: n.gs.players.map((p) =>
            p.seat === n.bettorSeat
              ? { ...p, user_id: 'another-id', username: 'another', is_horse: flag }
              : p
          ),
          humanUserIds: flag ? [] : ['another-id'],
        } as typeof n.gs;
        expect(flopCapKey(run({ ...n, gs }, { [OPTION]: true }).decision), n.k).toBe(
          flopCapKey(r.on.decision)
        );
      }
    }
  });
});
