/**
 * LAW (bettor3, 2026-12-28): the Omaha tournament options whose laws replay with opponent memory off do the same with
 * it on, as it is in play. The two laws they extend use replayAt, which sets the memory off; "0 of 4,631 changed" was
 * read that way for one of them and was only half the answer. Here the Horse holds a learned record of the player it
 * faces (the live completed-hand learner, fed 80 made-up public hands) and decides through replayAtWithMemory.
 *
 * Each case stands beside a control: the record is really learned, and it is really read (the same nodes answer or
 * report differently with an empty record). Root causes: docs/horse-root-causes.d/
 * omaha-tournament-facing-bet-price-read-nothing-about-the-bettor.md, omaha-tournament-rules-left-the-hand-at-14-big-blinds.md.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';

import {
  AsOfOpponentMemory,
  historyHandOf,
  replayAtWithMemory,
} from '../benchmark/ReplayOpponentMemory.js';
import {
  COMPLAINT_SEEDS,
  type ComplaintFixture,
  replayProfiles,
  stateAt,
} from './HorseComplaintReplay.js';
import { HorseMind } from './HorseMind.js';
import { buildHudPacket, clearDecisionHud, installDecisionHud } from './opponentHud/OpponentHud.js';
import { emptyHudProfile } from './opponentHud/OpponentHudProfile.js';

/** The rules of these hands that are ON in production (switch rows of 2026-12-27). */
const LIVE = {
  omahaStrategyInTournaments: true,
  omahaTurnRiverRaiseNeedsNuts: true,
  omahaPricedRaiseNeverMakesNonNutRaise: true,
  omahaNoDrawRaiseOutOfPosition: true,
  omahaFacingBetEv: true,
  omahaPairedBoardFoldRespectsPrice: true,
  omahaCardImpact: true,
  omahaBareOverpairOopFlopCheck: true,
};
type Recorded = ComplaintFixture & { node: number };
const load = (file: string) =>
  JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8')) as Record<string, Recorded>;
const BETTOR = load('./anOmahaTournamentFacingBetPriceReadsTheBettor.fixture.json');
const SHORT = load('./anOmahaOutOfPositionCheckHoldsBelowThePushFoldLine.fixture.json');

const D0 = Date.parse('2026-12-20T00:00:00Z');
const HANDS = 80;
/** One made-up heads-up PLO4 tournament hand, public actions only: the villain bets every street and is called down. */
function madeUp(i: number, villain: number, hero: number) {
  const act = (
    seat: number,
    action: string,
    amount: number,
    stage: string,
    pot = 0,
    toCall = 0
  ) => ({
    seat,
    userId: `p${seat}`,
    timestamp: D0 + i * 60_000,
    action,
    amount,
    stage,
    pot,
    toCall,
  });
  return historyHandOf({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    created_at: new Date(D0 + i * 60_000).toISOString(),
    gv: 'plo4',
    tid: '00000000-0000-4000-8000-0000000000aa',
    hn: 1_000_000 + i,
    tourney: true,
    bb: 60,
    np: 2,
    cc: ['Ah', '7d', '2c', 'Ks', '9h'],
    pl: [
      { seat: villain, userId: `p${villain}` },
      { seat: hero, userId: `p${hero}` },
    ],
    act: [
      { ...act(villain, 'sb', 30, 'preflop'), origin: 'forced' },
      { ...act(hero, 'bb', 60, 'preflop'), origin: 'forced' },
      act(villain, 'raise', 180, 'preflop', 90, 30),
      act(hero, 'call', 180, 'preflop', 240, 120),
      ...['flop', 'turn', 'river'].flatMap((stage, k) => {
        const pot = 360 * 3 ** k;
        return [
          act(hero, 'check', 0, stage, pot),
          act(villain, 'bet', pot, stage, pot),
          act(hero, 'call', pot, stage, pot * 2, pot),
        ];
      }),
    ],
    sd: [
      { user_id: `p${villain}`, mucked: false },
      { user_id: `p${hero}`, mucked: true },
    ],
  })!;
}

const N = COMPLAINT_SEEDS.length;
type Kinds = Record<string, number>;
function decide(fx0: Recorded, opts: Record<string, unknown>, hands = HANDS) {
  const fx = JSON.parse(JSON.stringify(fx0)) as Recorded;
  const st = stateAt(fx, fx.actions.find((a) => a.ord === fx.node)!);
  const villain = st.gs.players.find((p) => p.seat !== st.hero.seat)!.seat;
  const memory = new AsOfOpponentMemory(
    Array.from({ length: hands }, (_, i) => madeUp(i, villain, st.hero.seat)),
    { platformRows: true }
  );
  memory.learnThrough(D0 + 86_400_000);
  // control: the record of the player it faces is learned, every hand of it
  expect(memory.handsOf.get(`p${villain}`) ?? 0).toBe(hands);
  const live = replayProfiles(st.pn.mode).find((p) => p.live)!;
  const r = replayAtWithMemory(memory, st, live, COMPLAINT_SEEDS, { ...LIVE, ...opts });
  return { kinds: r.kinds as Kinds, sizesBb: r.sizesBb, receipts: r.receipts };
}
/** The packet the engine would attach for a bettor with these lifetime counts ([chances, hits]). */
function record(fx0: Recorded, counts: Record<string, [number, number]> | null) {
  clearDecisionHud();
  if (counts === null) return;
  const st = stateAt(fx0, fx0.actions.find((a) => a.ord === fx0.node)!);
  const at = Date.parse('2026-12-27T12:00:00Z');
  const profile = emptyHudProfile(
    `p${st.gs.players.find((p) => p.seat !== st.hero.seat)!.seat}`,
    'plo4'
  );
  profile.hands = 400;
  profile.recAt = at;
  for (const [stat, c] of Object.entries(counts)) {
    profile.life[stat] = [...c];
    profile.rec[stat] = [...c];
  }
  installDecisionHud(buildHudPacket('plo4', [profile], {}, at, st.pn.street as 'turn'));
}
const OFTEN_AND_WEAK: Record<string, [number, number]> = {
  't.betCk': [200, 150],
  'r.betCk': [200, 150],
  't.barrel': [100, 95],
  'r.barrel': [100, 95],
  'sd.strong.t': [40, 4],
  'sd.strong.r': [40, 4],
};
const RARE_AND_STRONG: Record<string, [number, number]> = {
  't.betCk': [200, 20],
  'r.betCk': [200, 20],
  't.barrel': [100, 30],
  'r.barrel': [100, 30],
  'sd.strong.t': [40, 39],
  'sd.strong.r': [40, 39],
};
const CALLED = BETTOR['63551628'];
const FOLDED = BETTOR['63549499'];

describe('the Omaha tournament options with opponent memory on', () => {
  afterEach(() => {
    HorseMind.reset();
    clearDecisionHud();
  });

  it('control: a learned record of the player is read by these decisions', () => {
    const differs = [CALLED, FOLDED, ...Object.values(SHORT)].filter(
      (fx) => JSON.stringify(decide(fx, {}, 0)) !== JSON.stringify(decide(fx, {}))
    );
    console.info(`[memory control] ${differs.length} nodes read the record`);
    expect(differs.length).toBeGreaterThan(0);
  }, 600_000);

  it('omahaTournamentFacingBetPriceReadsTheBettor: folds to the strong bettor, calls the frequent weak one, nothing without his record', () => {
    const on = { omahaTournamentFacingBetPriceReadsTheBettor: true };
    for (const fx of [CALLED, FOLDED]) {
      record(fx, null);
      expect(decide(fx, on).kinds).toEqual(decide(fx, {}).kinds);
    }
    record(CALLED, RARE_AND_STRONG);
    expect(decide(CALLED, {}).kinds).toEqual({ call: N });
    expect(decide(CALLED, on).kinds).toEqual({ fold: N });
    record(FOLDED, OFTEN_AND_WEAK);
    expect(decide(FOLDED, {}).kinds).toEqual({ fold: N });
    expect(decide(FOLDED, on).kinds).toEqual({ call: N });
  }, 600_000);

  it('omahaTournamentOutOfPositionChecksHoldBelowThePushFoldLine: a bet becomes a check, a short stack is left alone, nothing is added', () => {
    const on = { omahaTournamentOutOfPositionChecksHoldBelowThePushFoldLine: true };
    let becameCheck = 0;
    for (const [hand, fx] of Object.entries(SHORT)) {
      const before = decide(fx, {});
      const after = decide(fx, on);
      if (['63553374', '63549170'].includes(hand)) {
        // half the pot or less behind: the check has no purpose
        expect(after, hand).toEqual(before);
        continue;
      }
      expect(after.kinds, hand).toEqual({ check: N });
      if ((before.kinds.check ?? 0) < N) becameCheck++;
    }
    expect(becameCheck).toBeGreaterThan(0);
  }, 600_000);
});
