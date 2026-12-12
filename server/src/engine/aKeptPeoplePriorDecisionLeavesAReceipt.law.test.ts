/**
 * LAW (lead-19 record19 2026-12-11): a decision the people prior KEPT leaves a receipt, distinct from one it changed.
 *
 * WHY. HorseLogic.omahaFacingBetEvRule writes per-hand option receipts (HorseHandOptionReceipts) where an option
 * changed the incoming action, and, in the `evCall === legacyCall` branch, where an option kept an action its old
 * price would have changed (wager frequency, turn pot type, recency, both ways, posterior, river frequency recency,
 * deep turn, all-in final, mucked river bets, defend, shown defence). omahaFacingBetPriorIsPeopleMeasured (and its
 * river-only sibling) had no kept receipt: a facing-bet call that arrived as a call and that the people-measured
 * share kept (the old population prior folds it) left no row, so the hand could not say the option acted. Live
 * Dec 10-11: 7 of the 8 receipt-less live calls of the over-fold option were this path (mismatch19 follow-up C).
 *
 * THE LAW, through the engine's own decide on the audited real hands (public action and the deciding Horse's own
 * cards only):
 *  1. Every decision in which the people prior moved the verdict (fire omaha_people_prior_changed) carries exactly one
 *     people-prior rule receipt: omaha_people_prior_changed where the action changed (before != after) or
 *     omaha_people_prior_kept where it kept the incoming action (before = after, e.g. call>call).
 *  2. Both map to the option's hand row, so the kept row reads `omahaFacingBetPriorIsPeopleMeasured:call>call`.
 *  3. The receipt is evidence only: the action and amount are the same with telemetry listening or not.
 *  4. With the option off, no people-prior receipt at all.
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { replayProfiles, stateAt } from './HorseComplaintReplay.js';
import { HorseLogic } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import {
  disarmBrainTelemetryForTest,
  drainFires,
  enableBrainTelemetry,
  withDecisionFireScope,
} from './BrainTelemetry.js';
import {
  HAND_OPTION_RULE_RECEIPTS,
  handOptionReceiptText,
  handOptionReceiptsOf,
} from './HorseHandOptionReceipts.js';

afterEach(() => {
  drainFires();
  disarmBrainTelemetryForTest();
  HorseMind.reset();
});

const fixture = JSON.parse(
  gunzipSync(
    readFileSync(join(__dirname, 'HorseOmahaEquilibriumAnchor.realHands.fixture.json.gz'))
  ).toString('utf8')
) as { spots: Array<{ k: string; hand: never; ord: number }> };

const PEOPLE = 'omahaFacingBetPriorIsPeopleMeasured';
const SEEDS = Array.from({ length: 12 }, (_, i) => (i + 1) * 7919);

function decideAt(k: string, on: boolean, seed: number, listening: boolean) {
  const spot = fixture.spots.find((s) => s.k === k)!;
  const hand = spot.hand as { actions: Array<{ ord: number }> };
  const node = hand.actions.find((a) => a.ord === spot.ord)!;
  const st = stateAt(hand as never, node as never) as unknown as {
    hero: never;
    gs: never;
    pn: { mode: 'cash' | 'tournament' };
  };
  const prof = replayProfiles(st.pn.mode).find((p) => p.live)!;
  HorseMind.reset();
  drainFires();
  if (listening) enableBrainTelemetry();
  else disarmBrainTelemetryForTest();
  seedFastRandom(seed);
  const run = () =>
    HorseLogic.decide(
      structuredClone(st.hero),
      structuredClone(st.gs),
      prof.style as never,
      prof.mods as never,
      {
        mind: false,
        telemetry: listening,
        omahaFacingBetEv: true,
        ...(on ? { [PEOPLE]: true } : {}),
      } as never
    );
  if (!listening) return { value: run(), fired: new Set<string>(), ruleReceipts: [] as never[] };
  return withDecisionFireScope(run);
}

describe('a decision the people prior kept leaves a receipt, distinct from one it changed', () => {
  it('both receipts map to the option', () => {
    expect(HAND_OPTION_RULE_RECEIPTS.omaha_people_prior_changed).toBe(PEOPLE);
    expect((HAND_OPTION_RULE_RECEIPTS as Record<string, string>).omaha_people_prior_kept).toBe(
      PEOPLE
    );
    expect(
      (HAND_OPTION_RULE_RECEIPTS as Record<string, string>).omaha_river_only_people_prior_kept
    ).toBe('omahaRiverFacingBetPriorIsPeopleMeasured');
  });

  // The three audited spots the option calls (the old prior folds them); the other seven it folds.
  for (const k of ['cfbdc523', '0b9a6041', 'e2c72d84'])
    it(`${k}: every decision the prior moved names it once, kept (before = after) or changed (before != after)`, () => {
      let moved = 0;
      let kept = 0;
      for (const seed of SEEDS) {
        const on = decideAt(k, true, seed, true);
        const people = on.ruleReceipts.filter(
          (x: { receipt: string }) =>
            x.receipt === 'omaha_people_prior_changed' || x.receipt === 'omaha_people_prior_kept'
        ) as Array<{
          receipt: string;
          before: { action: string } | null;
          after: { action: string };
        }>;
        if (!on.fired.has('omaha_people_prior_changed')) {
          expect(people, `${k} seed ${seed}`).toEqual([]);
          continue;
        }
        moved++;
        expect(people.length, `${k} seed ${seed}: one people-prior receipt`).toBe(1);
        const [p] = people;
        if (p!.receipt === 'omaha_people_prior_kept') {
          kept++;
          expect(p!.before?.action).toBe(p!.after.action);
          expect(p!.after.action).toBe(on.value.action);
        } else expect(p!.before?.action).not.toBe(p!.after.action);
        const rows = (handOptionReceiptsOf(people) ?? []).map(handOptionReceiptText);
        expect(rows.length).toBe(1);
        expect(rows[0]!.startsWith(`${PEOPLE}:`)).toBe(true);
        if (p!.receipt === 'omaha_people_prior_kept')
          expect(rows[0]).toBe(`${PEOPLE}:${on.value.action}>${on.value.action}`);
        // evidence only: the same seed decides the same with nothing listening
        const quiet = decideAt(k, true, seed, false);
        expect(quiet.value.action).toBe(on.value.action);
        expect(quiet.value.amount ?? null).toBe(on.value.amount ?? null);
        // off: no receipt of the option
        const off = decideAt(k, false, seed, true);
        expect(
          (off.ruleReceipts as Array<{ receipt: string }>).filter((x) =>
            x.receipt.includes('people_prior')
          )
        ).toEqual([]);
      }
      // the audited call arrives as a call on most seeds: the kept path is what this law guards
      expect(moved).toBeGreaterThan(0);
      expect(kept).toBeGreaterThan(0);
    }, 300_000);
});
