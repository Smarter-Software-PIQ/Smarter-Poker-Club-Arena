/**
 * LAW: A REPLAYED TOURNAMENT DECISION REACHES THE PRIZE STEP, AND ANSWERS OR REFUSES THERE AS LIVE DID (2026-12-28,
 * PLO lead-28 bbcall3). Replay only: no live decision is touched. Root cause:
 * docs/horse-root-causes.d/a-replayed-tournament-decision-had-no-pots.md
 *
 * The prize arbiter runs only on a state that holds the pots. The table sends them; the stored node does not keep them
 * and the replayed state had none, so every replayed tournament decision was refused there ("state_contract") and every
 * tournament replay judged a Horse without its prize step.
 *  A  RECORDED: decisions of Dec 26-27, chosen by hash inside each class of what the live step did (answered on every
 *     street; silent for each reason seen; a player sitting out with chips in the pot). The replay on the recorded
 *     context answers where live answered and is silent where live was silent, and the action is live's on live's draw.
 *  B  the ORDER: the pots name the seats' ids, so they are made again when the ids change. Pots left on the old ids are
 *     refused as invalid input; pots left out are refused as before.
 *  C  who sat out is read from the record, and without a record the state says it is not known.
 *  D  the pots are the engine's own, side pots included; a cash node is what it was.
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  replayProfiles,
  stateAt,
  type ComplaintAction,
  type ExtractedHand,
} from '../engine/HorseComplaintReplay.js';
import { productionDecideOpts } from '../engine/HorseHoldemTournamentRaiseDefence.spots.js';
import { calculatePots } from '../engine/PokerEngine.js';
import type { Pot, SeatPlayer } from '../types.js';
import { withRecordedTournamentContext } from './ReplayLiveDecisionInputs.js';
import { AsOfOpponentMemory, replayAtWithMemory, withSeatIds } from './ReplayOpponentMemory.js';

interface Recorded {
  live: { prizeStepAnswered: boolean; action: string; drawSeed: number; why: string };
  record: {
    tc: { h?: { mx?: number[] }; k?: { sa?: number; sp?: number; se?: number; pc?: number[] } };
  };
  hand: ExtractedHand;
}
const FIXTURE = JSON.parse(
  readFileSync(
    new URL('./aReplayedTournamentDecisionReachesThePrizeStep.fixture.json', import.meta.url),
    'utf8'
  )
) as { decisions: Recorded[] };
const DECISIONS = FIXTURE.decisions;
/** The recorded decision: the last action of the hand. Its players' ids (h1, h2, ...) are not the ones stateAt gives (p1, p2, ...). */
const nodeOf = (d: Recorded): ComplaintAction => d.hand.actions[d.hand.actions.length - 1];
type State = ReturnType<typeof stateAt>;
type Gs = State['gs'] & { pots?: Pot[]; contestablePot?: number; players: SeatPlayer[] };
const gsOf = (st: State) => st.gs as Gs;

let PROD: Record<string, unknown> = {};
beforeAll(async () => {
  PROD = await productionDecideOpts();
});
const MEMORY = new AsOfOpponentMemory([]);
function decide(st: State, drawSeed: number) {
  const live = replayProfiles(st.pn.mode).find((p) => p.live)!;
  const r = replayAtWithMemory(MEMORY, st, live, [1], { ...PROD }, undefined, drawSeed);
  const step = Object.keys(r.receipts);
  return {
    answered: step.includes('phase7_tournament_utility'),
    refusal: step.find((k) => k.startsWith('phase7_unavailable_'))?.slice(19) ?? null,
    action: r.exact!.kind,
  };
}
const replayed = (d: Recorded, record: Recorded['record'] | null = d.record): State =>
  withRecordedTournamentContext(
    withSeatIds(stateAt(d.hand, nodeOf(d), { bountyAsOf: null }), d.hand),
    record,
    d.hand.tournamentId
  ).st;
/** Live's word for the action, in the replay's words. */
const word = (d: Recorded, kind: string): boolean =>
  kind === d.live.action ||
  (kind === 'raise' && d.live.action === 'bet') ||
  (kind === 'jam' && d.live.action === 'all_in') ||
  (kind === 'call' && d.live.action === 'all_in');

/**
 * Decisions recorded Dec 26-27 before #14897 (`prizeStepPlacesPaid`) refused every satellite with one left-over cash
 * place as `invalid_input`. Since #14897 those satellites intentionally reach the prize step
 * (`aSatelliteLeftOverPlaceReachesThePrizeStep.law.test.ts`), while every other recorded refusal stays silent.
 */
function expectedAnswered(d: Recorded): boolean {
  const k = d.record.tc.k;
  const satelliteLeftOverFixedBy14897 =
    d.live.why === 'invalid_input' &&
    k?.sa === 1 &&
    typeof k.sp === 'number' &&
    k.sp > 0 &&
    k.sp === k.se &&
    k.pc?.length === k.sp + 1;
  return satelliteLeftOverFixedBy14897 ? true : d.live.prizeStepAnswered;
}

describe('a replayed tournament decision reaches the prize step', () => {
  it('A: answers and refuses where live did, and takes live’s action on live’s draw', () => {
    const rows = DECISIONS.map((d) => ({ d, r: decide(replayed(d), d.live.drawSeed) }));
    const answered = rows.filter((x) => x.r.answered).length;
    expect(answered).toBeGreaterThanOrEqual(12);
    expect(rows.length - answered).toBeGreaterThanOrEqual(10);
    for (const { d, r } of rows)
      expect([d.hand.handId, d.live.why, r.answered]).toEqual([
        d.hand.handId,
        d.live.why,
        expectedAnswered(d),
      ]);
    for (const { r } of rows) expect(r.refusal).not.toBe('state_contract');
    const same = rows.filter(({ d, r }) => word(d, r.action)).length;
    console.log(
      `prize step as live on all ${rows.length}; action as live on ${same} of ${rows.length}`
    );
    // empty opponent memory here, live's own there: the measure on 1,285 decisions was 1,274 (99.1%)
    expect(same / rows.length).toBeGreaterThanOrEqual(0.9);
  }, 120_000);

  it('B: without pots every one is refused; with pots left on the old ids none is answered', () => {
    for (const d of DECISIONS.filter((x) => expectedAnswered(x))) {
      const st = replayed(d);
      const { pots: _pots, ...bare } = gsOf(st);
      expect(decide({ ...st, gs: bare } as State, d.live.drawSeed)).toMatchObject({
        answered: false,
        refusal: 'state_contract',
      });
      const old = gsOf(stateAt(d.hand, nodeOf(d), { bountyAsOf: null })).pots;
      expect(
        decide({ ...st, gs: { ...gsOf(st), pots: old } } as State, d.live.drawSeed)
      ).toMatchObject({ answered: false, refusal: 'invalid_input' });
    }
  }, 120_000);

  it('B: the pots name the ids the seats carry, before and after the ids change', () => {
    for (const d of DECISIONS) {
      const raw = stateAt(d.hand, nodeOf(d), { bountyAsOf: null });
      for (const st of [raw, withSeatIds(raw, d.hand), replayed(d)]) {
        const gs = gsOf(st);
        const ids = gs.players.map((p) => p.user_id);
        expect(gs.pots!.length).toBeGreaterThan(0);
        for (const pot of gs.pots!) for (const id of pot.eligiblePlayers) expect(ids).toContain(id);
        expect(gs.pots).toEqual(calculatePots(gs.players));
      }
    }
  });

  it('C: who sat out comes from the record; without one the state says it is not known', () => {
    const out = DECISIONS.filter((d) => (d.record.tc.h?.mx ?? []).length > 0);
    expect(out.length).toBeGreaterThan(0);
    for (const d of out) {
      const st = replayed(d) as State;
      expect(st.sitOuts).toBe('recorded');
      const marked = gsOf(st).players.filter((p) => p.is_sitting_out);
      expect(marked.map((p) => p.seat).sort()).toEqual([...d.record.tc.h!.mx!].sort());
      expect(replayed(d, null).sitOuts).toBe('not_recorded');
    }
    // with chips of his in the pot live's step is silent; the same decision with his mark dropped would be answered
    const silent = out.filter((d) => d.live.why === 'candidate_settlement');
    expect(silent.length).toBeGreaterThan(0);
    for (const d of silent) {
      const { mx: _mx, ...h } = d.record.tc.h!;
      const unmarked = { tc: { ...d.record.tc, h } };
      expect(decide(replayed(d), d.live.drawSeed).answered).toBe(false);
      expect(decide(replayed(d, unmarked), d.live.drawSeed).answered).toBe(true);
    }
  }, 60_000);

  it('D: side pots are kept, and a cash node gets none of it', () => {
    const d = DECISIONS[0];
    const node = structuredClone(nodeOf(d));
    const pn = node.publicNode!;
    // three live players with 100, 300 and 500 in: a main pot and two side pots
    const inFor = [100, 300, 500];
    pn.seats = pn.seats.map(([seat], i) => [
      seat,
      i === 0 ? 0 : 1000,
      0,
      i < 3 ? inFor[i] : 0,
      0,
      0,
      i === 0 ? 2 : i < 3 ? 0 : 1,
    ]);
    const heroSeat = pn.seats[1][0];
    pn.actorSeat = heroSeat;
    node.seat = heroSeat;
    const hand = {
      ...d.hand,
      horseHoleCards: { [`h${heroSeat}`]: Object.values(d.hand.horseHoleCards)[0] },
      players: pn.seats.map(([seat]) => ({ seat, userId: `h${seat}`, isHorse: true })),
      actions: [node],
    } as ExtractedHand;
    const gs = gsOf(withSeatIds(stateAt(hand, node, { bountyAsOf: null }), hand));
    expect(gs.pots!.map((p) => [p.amount, p.eligiblePlayers.length])).toEqual([
      [300, 3],
      [400, 2],
      [200, 1],
    ]);
    const cash = structuredClone(node);
    cash.publicNode!.mode = 'cash';
    cash.publicNode!.tournamentStage = null;
    const raw = stateAt(hand, cash);
    for (const st of [raw, withSeatIds(raw, hand)])
      for (const key of ['pots', 'contestablePot', 'variantRules'])
        expect(st.gs).not.toHaveProperty(key);
  });
});
