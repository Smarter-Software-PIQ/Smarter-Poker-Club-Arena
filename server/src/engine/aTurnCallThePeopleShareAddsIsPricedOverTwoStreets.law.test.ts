/**
 * LAW: A TURN CALL THE PEOPLE-MEASURED SHARE ADDS IS PRICED OVER TWO STREETS (PLO/NLH Strategy lane lead-25 worker plo28
 * 2026-12-24, omahaPeoplePriorTurnCallIsPricedOverTwoStreets, default OFF, read `=== true`).
 *
 * omahaFacingBetPriorIsPeopleMeasured prices a heads-up turn bet on the people-measured share and turns folds into calls.
 * On the live record (Dec 14-24 2026, hands with a person) those added turn calls realised -29.5 +/- 10.6 bb each with
 * all-in luck removed while the call itself priced break-even on known cards: a turn call with chips behind has a river
 * bet to face, and the flat realization factor does not ask whether THIS hand can face it
 * (docs/horse-root-causes.d/a-turn-call-the-people-share-added-was-priced-on-one-street.md). The laws, on real turn
 * decisions through the engine's own decide:
 *  - the option acts only where the share ADDS a turn call (the reads before the share fold), and there it says, per
 *    hand, whether the call stood (kept) or the fold before the share stood (refused);
 *  - every change is a call that becomes that fold; a call the earlier reads already make, a fold, a raise, an all-in
 *    and every decision of another street or shape are never touched;
 *  - it both refuses and keeps on real hands (it is a price, not a rule that folds or calls every such hand);
 *  - with the parent off, with the option off or explicitly false, and in a tournament nothing changes and nothing fires;
 *  - identity never enters: another id, or the bettor flagged a Horse or a person, decides the same; every seed decides the same.
 */
import { describe, expect, it } from 'vitest';
import { flopCapDecide, flopCapKey } from './HorseOmahaFlopPressureCap.test-support.js';
import { omahaPeoplePriorTurnCallIsOpenToTwoStreets } from './HorseOmahaFacingBetPeoplePrior.js';
import {
  loadPeoplePriorTurnNodes,
  type PeoplePriorTurnNode,
} from './HorseOmahaPeoplePriorTurnTwoStreet.test-support.js';

const OPTION = 'omahaPeoplePriorTurnCallIsPricedOverTwoStreets';
const PARENT = 'omahaFacingBetPriorIsPeopleMeasured';
const KEPT = 'omaha_people_prior_turn_call_two_street_kept';
const REFUSED = 'omaha_people_prior_turn_call_two_street_refused';
const PARENT_CHANGED = 'omaha_people_prior_changed';
const act = (k: string) => k.split(':')[0];

describe('LAW: a turn call the people-measured share adds is priced over two streets', () => {
  const nodes = loadPeoplePriorTurnNodes();
  const run = (n: PeoplePriorTurnNode, opts: Record<string, unknown>, seed = 1) =>
    flopCapDecide(n.player, n.gs, { ...n.opts, ...opts }, seed, true);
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
  const changed = runs.filter((r) => flopCapKey(r.on.decision) !== flopCapKey(r.off.decision));

  it('the fixture holds real heads-up turn decisions, the share on, and no other seat cards', () => {
    expect(nodes.length).toBeGreaterThanOrEqual(100);
    for (const n of nodes) {
      expect(n.gs.stage).toBe('turn');
      expect(n.opts[PARENT]).toBe(true);
      expect(n.opts[OPTION]).toBeUndefined();
      expect(n.gs.players.filter((p) => !p.is_folded)).toHaveLength(2);
      for (const p of n.gs.players) {
        if (p.seat !== n.player.seat) expect(p.cards).toBeUndefined();
        expect(p.user_id).toBe(`seat-${p.seat}`);
      }
    }
  });

  it('it acts exactly where the share adds a turn call, and says kept or refused there', () => {
    const added = runs.filter((r) => r.added);
    expect(added.length).toBeGreaterThanOrEqual(40);
    for (const r of runs) {
      const said = Number(r.on.fired.has(KEPT)) + Number(r.on.fired.has(REFUSED));
      expect(said, r.n.k).toBe(r.added ? 1 : 0);
      expect(r.off.fired.has(KEPT) || r.off.fired.has(REFUSED), r.n.k).toBe(false);
    }
  });

  it('every change is an added call that becomes the fold before the share; nothing else moves', () => {
    expect(changed.length).toBeGreaterThanOrEqual(10);
    for (const r of changed) {
      expect(r.added, r.n.k).toBe(true);
      expect(act(flopCapKey(r.off.decision)), r.n.k).toBe('call');
      expect(flopCapKey(r.on.decision), r.n.k).toBe(flopCapKey(r.parentOff.decision));
      expect(act(flopCapKey(r.on.decision)), r.n.k).toBe('fold');
      expect(r.on.fired.has(REFUSED), r.n.k).toBe(true);
      // the fold that stands is the base verdict: the parent no longer says it changed the decision
      expect(r.on.fired.has(PARENT_CHANGED), r.n.k).toBe(false);
    }
    for (const r of runs) {
      if (r.on.fired.has(REFUSED)) expect(changed.includes(r), r.n.k).toBe(true);
      // a call the reads before the share already make, a fold, a raise and an all-in stay as they are
      if (!r.added) expect(flopCapKey(r.on.decision), r.n.k).toBe(flopCapKey(r.off.decision));
    }
  });

  it('it is a price, not a rule: on real hands it refuses some added calls and keeps others', () => {
    const kept = runs.filter((r) => r.on.fired.has(KEPT));
    expect(kept.length).toBeGreaterThanOrEqual(10);
    expect(changed.length / (changed.length + kept.length)).toBeGreaterThan(0.1);
    expect(changed.length / (changed.length + kept.length)).toBeLessThan(0.9);
    for (const r of kept) expect(flopCapKey(r.on.decision), r.n.k).toBe(flopCapKey(r.off.decision));
  });

  it('with the parent off, off, explicitly false, or in a tournament: nothing changes and nothing fires', () => {
    for (const r of runs) {
      const n = r.n;
      const alone = run(n, { [PARENT]: false, [OPTION]: true });
      expect(flopCapKey(alone.decision), n.k).toBe(flopCapKey(r.parentOff.decision));
      expect(alone.fired.has(KEPT) || alone.fired.has(REFUSED), n.k).toBe(false);
      const no = run(n, { [OPTION]: false });
      expect(flopCapKey(no.decision), n.k).toBe(flopCapKey(r.off.decision));
      expect(no.fired.has(KEPT) || no.fired.has(REFUSED), n.k).toBe(false);
    }
    for (const r of changed) {
      const trn = { ...r.n, gs: { ...r.n.gs, gameMode: 'tournament' } as typeof r.n.gs };
      const a = run(trn, {});
      const b = run(trn, { [OPTION]: true });
      expect(flopCapKey(b.decision), r.n.k).toBe(flopCapKey(a.decision));
      expect(b.fired.has(KEPT) || b.fired.has(REFUSED), r.n.k).toBe(false);
    }
  });

  it('identity never enters, and every seed decides the same', () => {
    for (const r of runs.filter((x) => x.added)) {
      const n = r.n;
      const want = flopCapKey(r.on.decision);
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
        expect(flopCapKey(run({ ...n, gs }, { [OPTION]: true }).decision), n.k).toBe(want);
      }
      for (const seed of [7, 42])
        expect(flopCapKey(run(n, { [OPTION]: true }, seed).decision), n.k).toBe(want);
    }
  });

  it('the spot is the heads-up turn call with chips behind: the river, a final call and a field are outside it', () => {
    const spot = { street: 'turn', final: false, callers: 0, allIns: 0, behind: 0 };
    expect(omahaPeoplePriorTurnCallIsOpenToTwoStreets(spot)).toBe(true);
    expect(omahaPeoplePriorTurnCallIsOpenToTwoStreets({ ...spot, street: 'river' })).toBe(false);
    expect(omahaPeoplePriorTurnCallIsOpenToTwoStreets({ ...spot, final: true })).toBe(false);
    expect(omahaPeoplePriorTurnCallIsOpenToTwoStreets({ ...spot, callers: 1 })).toBe(false);
    expect(omahaPeoplePriorTurnCallIsOpenToTwoStreets({ ...spot, allIns: 1 })).toBe(false);
    expect(omahaPeoplePriorTurnCallIsOpenToTwoStreets({ ...spot, behind: 1 })).toBe(false);
  });
});
