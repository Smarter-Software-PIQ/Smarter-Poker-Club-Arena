/**
 * LAW: AT A TINY PRICE, A CALL THE HORSE'S OWN BAR MADE IS STILL A CALL AT THE END OF THE DECISION (PLO lane worker
 * hetiny3 for lead-28, 2026-12-28).
 *
 * WHY. Hand 63630269 (PLO5 cash) was folded by two rules, one behind the other: the paired-board fold, and behind it the
 * facing-bet value rule. A repair of the first alone left the hand folded, and a test of that rule alone was green. The
 * census (everyFoldOfACallKnowsTheTinyBetLine) reads each rule; this law reads the FINAL action.
 *
 * WHAT. Every recorded node of the tiny-price laws, every game and format they hold, is decided by HorseLogic.decide on
 * 10 seeds with opponent memory on and off. Where the reference exit is a call (the bar was cleared) and the price is on
 * the token line, the answer that leaves the decision must be the call.
 *
 * THE DECLARED EXCEPTION, held by hand number: in Omaha cash with two or more opponents still in, the facing-bet value
 * rule prices the field and may fold (lead-28, 2026-12-28). A hand that joins or leaves that list turns this law red.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  decisionBranchSoFar,
  enableBrainTelemetry,
  withDecisionFireScope,
} from './BrainTelemetry.js';
import { replayProfiles, stateAt, type ComplaintFixture } from './HorseComplaintReplay.js';
import { seedFastRandom } from './HorseEval.js';
import { HorseLogic } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { tokenCallIsATokenOfPotAndStack } from './HorseTokenCallPrice.js';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const LIVE = {
  omahaStrategyInTournaments: true,
  omahaFacingBetEv: true,
  omahaCheapCallEquityIsNodeKeyed: true,
  omahaPairedBoardFoldRespectsPrice: true,
};
/** Omaha cash, two opponents still in: the value rule decides. */
const THE_FIELD_DECIDES = ['62972221', '63142810', '63630269'];
type Recorded = ComplaintFixture & { node: number };
/** Every recorded tiny-price node of the lane's laws: a new law's fixture file is read by its name. */
const FILES = readdirSync(HERE).filter((f) => /Tiny(Bet|Price).*\.fixture\.json$/.test(f));
const nodes = FILES.flatMap((file) =>
  Object.entries(JSON.parse(readFileSync(`${HERE}${file}`, 'utf8')) as Record<string, Recorded>)
);

function finalActions(mind: boolean) {
  enableBrainTelemetry();
  const checked: Record<string, number> = {};
  const folded: string[] = [];
  const byTheField = new Set<string>();
  for (const [hand, fixture] of nodes) {
    const fx = structuredClone(fixture);
    const st = stateAt(fx, fx.actions.find((a) => a.ord === fx.node)!);
    const live = replayProfiles(st.pn.mode).find((p) => p.live)!;
    const game = `${fx.variant} ${st.pn.mode}`;
    for (let seed = 1; seed <= 10; seed++) {
      seedFastRandom(seed * 7919);
      HorseMind.reset();
      let action = '';
      const note = withDecisionFireScope(() => {
        action = HorseLogic.decide(st.hero, st.gs, live.style, live.mods, {
          telemetry: true,
          mind,
          ...LIVE,
        } as never).action;
        return decisionBranchSoFar();
      }).value;
      const price = note?.price;
      if (note?.action !== 'call' || typeof price !== 'number') continue;
      if (!tokenCallIsATokenOfPotAndStack(price, Number(st.gs.toCall), st.hero.stack)) continue;
      checked[game] = (checked[game] ?? 0) + 1;
      const opponentsIn = st.gs.players.filter(
        (p) => p.seat !== st.hero.seat && !p.is_folded
      ).length;
      if (action === 'fold' && /^plo\d cash$/.test(game) && opponentsIn >= 2) byTheField.add(hand);
      else if (action !== 'call' && action !== 'all_in')
        folded.push(`${hand} ${game} seed ${seed}: ${note.code} became ${action}`);
    }
  }
  HorseMind.reset();
  return { checked, folded, byTheField: [...byTheField].sort() };
}

describe('at a tiny price a call the bar made is a call at the end of the decision', () => {
  it.each([
    ['on', true],
    ['off', false],
  ] as const)(
    'opponent memory %s',
    (_name, mind) => {
      const { checked, folded, byTheField } = finalActions(mind);
      expect(folded).toEqual([]);
      expect(byTheField).toEqual(THE_FIELD_DECIDES);
      // never vacuous: Hold'em tournaments, and four, five and six cards in cash and four and six in tournaments
      for (const game of [
        'nlh tournament',
        'plo4 cash',
        'plo5 cash',
        'plo6 cash',
        'plo4 tournament',
        'plo6 tournament',
      ])
        expect([game, (checked[game] ?? 0) > 0]).toEqual([game, true]);
    },
    600_000
  );
});
