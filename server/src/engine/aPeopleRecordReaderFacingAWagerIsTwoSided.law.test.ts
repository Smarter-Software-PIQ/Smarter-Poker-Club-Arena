/**
 * LAW: A PEOPLE-RECORD READER IN A FACING-WAGER SPOT IS TWO-SIDED, OR IT DECLARES WHY NOT (PLO-OWNER lead-14 lane
 * NLH2SIDE, 2026-12-03; docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md "a people-record reader that can only add calls").
 *
 * WHY. Every Hold'em reader of the opponent's own record facing his wager was built by an over-folding order as a
 * repair of the brain's FOLD only (`if (decision.action !== 'fold' ...) return decision`): holdemRiverFacingBetOnPeople,
 * holdemTurnRiverPlanOnPeople. The CALL was never re-priced, so a value-honest bettor's record said "fold" and nothing
 * listened (NLH-CASH audit 2026-12-03: river calls -7.44 +/- 2.87 bb against a player whose shown river bets were 95%
 * value). holdemFacingWagerIsPricedBothWays prices both directions.
 *
 * THE LAW, on HorseLogic.ts:
 *  1. Every decision hook (a static method taking `decision: HorseDecision` first) that reads a per-opponent record and
 *     returns early unless the decision is a fold (or unless it is a call) is DECLARED below with the reason and the
 *     two-sided option that covers its other direction; a new one-sided reader fails this law until declared.
 *  2. Every reader declared two-sided has neither early return and can produce both a fold and a call; on real
 *     recorded nodes it turns a call into a fold against a value-only record and a fold into a call against an all-air
 *     record (the fixture of aHoldemFacingWagerIsPricedBothWays.law.test.ts).
 *  3. The Omaha fold -> call-only sub-reads inside omahaFacingBetEvRule's two-sided verdict are counted and declared.
 * MUTATION-CHECKED (BUILD.md lane NLH2SIDE): a fold-only early return added to holdemFacingWagerTwoSided fails 2; an
 * undeclared fold-only reader fails 1.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintAction,
  type ExtractedHand,
} from './HorseComplaintReplay.js';
import {
  holdemBetReadNewStore,
  holdemBetReadNote,
  holdemBetReadNoteRaise,
  holdemBetReadNoteTurn,
  holdemBetReadNoteTurnLine,
  holdemBetReadSizeIndex,
  holdemBetReadUseStore,
} from './HorseHoldemBetRead.js';
import { holdemFacingBetLineOf } from './HorseHoldemFacingBetPeoplePrior.js';
import { holdemFacingWagerFlopLineOf } from './HorseHoldemFacingWagerTwoSided.js';

const SRC = readFileSync(new URL('./HorseLogic.ts', import.meta.url), 'utf8');
const READER =
  /\b(holdemBetRead\w*Of|omahaBetRead\w*Of|holdemFacingBetOwnShares|holdemTurnFacingBetOwnShares|holdemTurnFacingWagerOwnShares|holdemFacingRaiseOwnShares)\(/;
const FOLD_ONLY = /if \(decision\.action !== 'fold'(\s*\|\|[\s\S]{0,160}?)?\)\s*return decision;/;
const CALL_ONLY = /if \(decision\.action !== 'call'(\s*\|\|[\s\S]{0,160}?)?\)\s*return decision;/;

/** One-sided readers, each with why and the option that prices its other direction. */
const ONE_SIDED_DECLARED: Readonly<Record<string, string>> = Object.freeze({
  holdemRiverFacingBetOnPeople:
    'holdemRiverFacingBetPriorIsPeopleMeasured (lead-9, over-folding order) repairs a FOLD only; the call side of the same spot is priced by holdemFacingWagerIsPricedBothWays, which runs after it',
  holdemTurnRiverPlanOnPeople:
    'holdemTurnFacingBetAfterCheckedFlopIsPeoplePriced (lead-10, over-folding order) repairs a FOLD only; the call side of the same spot is priced by holdemFacingWagerIsPricedBothWays, which runs after it',
});
/** Two-sided readers and the option each one is. */
const TWO_SIDED: Readonly<Record<string, string>> = Object.freeze({
  holdemFacingWagerTwoSided: 'holdemFacingWagerIsPricedBothWays',
});
/** Omaha fold -> call-only sub-reads INSIDE omahaFacingBetEvRule (its verdict is two-sided: call -> fold and fold -> call). */
const OMAHA_FOLD_TO_CALL_SUBREADS: readonly string[] = Object.freeze([
  "omahaRiverBetPriorReadsHisFrequency: a frequency above people's read as non-value can add a call; the base two-sided verdict still folds on his shown record",
  "omahaTurnBetPriorIsPotTypeSplit: the re-raised pot's turn read can add a call; the base two-sided verdict still folds",
  'omahaRiverCheckedTurnBetReadsHisLineFrequency: his line frequency can add a call; the base two-sided verdict still folds',
]);
const OMAHA_SUBREAD = /verdict && !verdict\.call\)|const called = !verdict\.call && /g;

function hooks(): Array<{ name: string; body: string }> {
  const ms = [...SRC.matchAll(/\n  (?:private )?static (\w+)\(/g)];
  const out: Array<{ name: string; body: string }> = [];
  for (let i = 0; i < ms.length; i++) {
    const m = ms[i]!;
    const body = SRC.slice(m.index!, i + 1 < ms.length ? ms[i + 1]!.index! : SRC.length);
    if (/^\n  (?:private )?static \w+\(\s*decision: HorseDecision/.test(body))
      out.push({ name: m[1]!, body });
  }
  return out;
}

describe('LAW: a people-record reader facing a wager is two-sided or declares why not', () => {
  it('every one-sided record reader is declared, with the option that prices its other direction', () => {
    const found = hooks().filter(
      (h) => READER.test(h.body) && (FOLD_ONLY.test(h.body) || CALL_ONLY.test(h.body))
    );
    expect(found.length).toBeGreaterThan(0);
    for (const h of found) {
      expect(
        ONE_SIDED_DECLARED,
        `${h.name} reads a per-opponent record and acts one way only: make it two-sided or declare it`
      ).toHaveProperty(h.name);
      const covering = Object.values(TWO_SIDED);
      expect(covering.some((o) => (ONE_SIDED_DECLARED[h.name] as string).includes(o))).toBe(true);
    }
    // every declared one is still there and still one-sided (a stale declaration is refused)
    for (const name of Object.keys(ONE_SIDED_DECLARED))
      expect(found.map((h) => h.name)).toContain(name);
  });

  it('every two-sided reader has no one-way early return and can return both a fold and a call', () => {
    const all = new Map(hooks().map((h) => [h.name, h.body]));
    for (const [name, option] of Object.entries(TWO_SIDED)) {
      const body = all.get(name);
      expect(body, name).toBeDefined();
      expect(READER.test(body!)).toBe(true);
      expect(FOLD_ONLY.test(body!), `${name} returns early unless the decision is a fold`).toBe(
        false
      );
      expect(CALL_ONLY.test(body!), `${name} returns early unless the decision is a call`).toBe(
        false
      );
      expect(body!).toMatch(/action: 'fold'/);
      expect(body!).toMatch(/action: 'call'/);
      expect(SRC).toMatch(new RegExp(`${option}\\?: boolean`));
    }
  });

  it('the Omaha fold -> call-only sub-reads inside the two-sided Omaha verdict are all declared', () => {
    expect([...SRC.matchAll(OMAHA_SUBREAD)].length).toBe(OMAHA_FOLD_TO_CALL_SUBREADS.length);
  });

  it('on real recorded nodes the two-sided reader turns a call into a fold and a fold into a call', () => {
    const FIX = JSON.parse(
      readFileSync(
        new URL('./HorseHoldemFacingWagerIsPricedBothWays.fixture.json', import.meta.url),
        'utf8'
      )
    ) as {
      productionOpts: Record<string, unknown>;
      nodes: Array<{
        hand: ExtractedHand;
        ord: number;
        street: string;
        kind: string;
        expect: string;
      }>;
    };
    const prof = replayProfiles('cash')[0];
    const run = (n: (typeof FIX.nodes)[number], region: number) => {
      const store = holdemBetReadNewStore();
      const prev = holdemBetReadUseStore(store);
      try {
        const st = stateAt(n.hand, n.hand.actions.find((a) => a.ord === n.ord) as ComplaintAction);
        const gs = st.gs as unknown as {
          pot: number;
          players: Array<{ seat: number; user_id: string; bet: number; is_folded: boolean }>;
          actionHistory: Array<{ seat: number; stage: string; action: string }>;
        };
        const hero = (n.hand.actions.find((a) => a.ord === n.ord) as ComplaintAction).seat;
        const opp = gs.players.find((p) => p.seat !== hero && !p.is_folded)!;
        const size = holdemBetReadSizeIndex(opp.bet / (gs.pot - opp.bet));
        for (let i = 0; i < 12; i++) {
          if (n.kind === 'raise')
            holdemBetReadNoteRaise(opp.user_id, n.street === 'turn' ? 0 : 1, region);
          else if (n.street === 'river')
            holdemBetReadNote(
              opp.user_id,
              holdemFacingBetLineOf(gs.actionHistory, opp.seat),
              size,
              region
            );
          else {
            const line = holdemFacingWagerFlopLineOf(gs.actionHistory, opp.seat);
            if (line === 'x') holdemBetReadNoteTurn(opp.user_id, size, region);
            else holdemBetReadNoteTurnLine(opp.user_id, line, size, region);
          }
        }
        return Object.keys(
          replayAt(st, prof, [1, 7, 42], {
            ...FIX.productionOpts,
            holdemFacingWagerIsPricedBothWays: true,
          }).kinds
        );
      } finally {
        holdemBetReadUseStore(prev);
      }
    };
    const c2f = FIX.nodes.find((n) => n.expect === 'value_record_fold')!;
    const f2c = FIX.nodes.find((n) => n.expect === 'air_record_call')!;
    expect(run(c2f, 0)).toEqual(['fold']);
    expect(run(f2c, 5)).toEqual(['call']);
  });
});
