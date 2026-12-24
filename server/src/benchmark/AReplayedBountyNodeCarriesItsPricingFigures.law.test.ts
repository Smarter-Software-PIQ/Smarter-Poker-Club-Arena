/**
 * LAW: the committed replay harness hands a bounty-event node the pricing figures a knockout head is priced on, and
 * never passes off a node it could not price as one where the option had nothing to say (2026-12-24;
 * docs/horse-root-causes.d/the-committed-replay-gave-a-bounty-head-no-pricing-figures.md).
 *
 * The live context carries committedPrizePoolCents, dueAddOnPricingPoolCents, dueAddOnChips and finalPoolCentsPerChip;
 * a recorded node does not, and scripts/audited-node-option-replay.ts installed none, so every option that prices a
 * head on them stood aside on every node (the Replay row of the knockout head option came from a lane-side copy of
 * the harness on 2026-12-23). Pinned here:
 *  - without the figures the head has no chip value on a replayed PKO node (the inert replay), with them it has one;
 *  - the figures installed are the engine's own functions of the hand's record, never re-derived here;
 *  - recorded figures are kept, a node outside a bounty event is left alone, a bounty node with no record is 'missing';
 *  - a file that is not a pricing file, or holds a malformed record, is refused whole;
 *  - the harness installs them on the state of every arm and refuses a 'missing' node when a file was given.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import FIXTURE from '../engine/horseComplaints/qq-opener-folds-to-an-all-in-3-bet.fixture.json';
import {
  stateAt,
  type ComplaintAction,
  type ExtractedHand,
} from '../engine/HorseComplaintReplay.js';
import { exactHeadCentsPerChip } from '../engine/HorseHoldemTournamentExactHead.js';
import { dueHeadCentsPerChip } from '../engine/HorseHoldemTournamentDueAddOnPoolHead.js';
import {
  committedPrizePoolOfRow,
  dueAddOnPricingOfRow,
  finalPoolPerChipOfRow,
} from '../services/TournamentBrainContext.js';
import {
  PRICING_FIGURE_KEYS,
  REPLAY_PRICING_SCHEMA,
  ReplayPricingAsOf,
  installReplayPricing,
  pricingFiguresOfRecord,
  type ReplayPricingRecord,
} from './ReplayPricingAsOf.js';

const T = Date.parse('2026-12-01T12:00:00Z');
const HAND = '00000000-0000-4000-8000-0000000c0099';
const FX = FIXTURE as unknown as {
  hole: Record<string, ExtractedHand['horseHoleCards'][string]>;
  actions: ComplaintAction[];
};
const NODE_ORD = 11; // the Horse in seat 2 facing seat 5's all-in

const BOUNTY = {
  rules: 'tournament-bounty-public-v1',
  bountyFactor: 0.5,
  prizePoolCents: 100_000,
  bountyPoolCents: 100_000,
  meanBountyCents: 1_200,
  mysteryChestsLeft: 0,
  mysteryMeanCents: 0,
  mysteryTopCents: 0,
  mysteryTopLive: false,
  headsBySeat: [
    [2, 1_000],
    [5, 4_000],
  ],
};

/** The fixture hand in a PKO event (or a regular one), its bounty block recorded, with any extra recorded stage fields. */
function hand(pko: boolean, stageExtra: Record<string, unknown> = {}): ExtractedHand {
  return {
    handId: HAND,
    tournamentId: '00000000-0000-4000-8000-0000000c0001',
    variant: 'nlh',
    bigBlind: 150,
    smallBlind: 75,
    players: [1, 2, 4, 5, 6, 7, 8, 9].map((seat) => ({
      seat,
      userId: seat === 5 ? 'person-5' : `h${seat}`,
      isHorse: seat !== 5,
    })),
    horseHoleCards: { h2: FX.hole['2']! },
    actions: FX.actions.map((a) => {
      const pn = a.publicNode
        ? {
            ...a.publicNode,
            tournamentStage: {
              ...(a.publicNode.tournamentStage as Record<string, unknown>),
              isPko: pko,
              isBounty: pko,
              ...(pko ? { bounty: BOUNTY } : {}),
              ...stageExtra,
            },
          }
        : undefined;
      return {
        ...a,
        userId: a.seat === 5 ? 'person-5' : `h${a.seat}`,
        timestamp: T + a.ord,
        ...(pn ? { publicNode: pn } : {}),
      } as ComplaintAction;
    }),
  };
}
const nodeOf = (h: ExtractedHand) => h.actions.find((a) => a.ord === NODE_ORD)!;
const tournamentOf = (st: { gs: unknown }) =>
  (st.gs as { tournament: Record<string, unknown> }).tournament;

/** A 20 buy-in PKO (10 to the head) with rebuys and an add-on still to come: 465 entries, 163 rebuys, 446 seated without the add-on. */
const RECORD: ReplayPricingRecord = {
  row: {
    tournament_type: 'MTT',
    variant: 'progressive_bounty',
    max_players: null,
    table_size: null,
    payout_structure: null,
    bounty_pool: null,
    is_pko: true,
    is_bounty: true,
    is_mystery_bounty: false,
    free_buy: false,
    buy_in_amount: 20,
    buy_in_fee: 0,
    bounty_amount: 10,
    starting_chips: 3000,
    rebuy_cost: 20,
    rebuy_chips: 3000,
    add_on_available: true,
    addon_cost: 20,
    addon_chips: 3000,
    guaranteed_prize: 0,
    prize_pool: 0,
    prize_pool_finalized: false,
  } as unknown as ReplayPricingRecord['row'],
  counts: { entries: 465, recoveries: 163, addOns: 0 },
  seated: { seatedWithoutAddOn: 446, addOnOver: false },
  format: 'mtt',
  avgStackChips: 4224,
};
const FILE = { schema: REPLAY_PRICING_SCHEMA, hands: { [HAND]: RECORD } };

describe('a replayed bounty node carries its pricing figures', () => {
  it('without them a head has no chip value on the replayed node; installed, it has one', () => {
    const h = hand(true);
    const bare = stateAt(h, nodeOf(h));
    expect(bare.bounty).toBe('recorded');
    for (const k of PRICING_FIGURE_KEYS) expect(tournamentOf(bare)[k]).toBe(undefined);
    // the inert replay: both head prices are unreadable
    expect(exactHeadCentsPerChip(tournamentOf(bare) as never)).toBeNull();
    expect(dueHeadCentsPerChip(tournamentOf(bare) as never)).toBeNull();
    expect(installReplayPricing(bare, null, HAND)).toBe('missing');

    const st = stateAt(h, nodeOf(h));
    expect(installReplayPricing(st, new ReplayPricingAsOf(FILE), HAND)).toBe('reconstructed');
    const t = tournamentOf(st);
    expect(exactHeadCentsPerChip(t as never)).toBeGreaterThan(0);
    expect(dueHeadCentsPerChip(t as never)).toBeGreaterThan(0);
    expect(t.avgStackChips).toBe(4224);
    // the bounty figures of the node are untouched
    expect(t).toMatchObject({ bountyFactor: 0.5, meanBountyCents: 1_200 });
  });

  it("the figures are the engine's own functions of the record", () => {
    const f = pricingFiguresOfRecord(RECORD);
    const due = dueAddOnPricingOfRow(RECORD.row, RECORD.counts, RECORD.seated, 'mtt');
    expect(f).toEqual({
      committedPrizePoolCents: committedPrizePoolOfRow(RECORD.row, RECORD.counts, 'mtt'),
      dueAddOnPricingPoolCents: due.dueAddOnPricingPoolCents,
      dueAddOnChips: due.dueAddOnChips,
      finalPoolCentsPerChip: finalPoolPerChipOfRow(RECORD.row, RECORD.counts, RECORD.seated, 'mtt'),
    });
    for (const k of PRICING_FIGURE_KEYS) expect(Number.isFinite(f[k])).toBe(true);
    expect(f.finalPoolCentsPerChip).toBeGreaterThan(0);
    // more purchases before the decision, a larger committed pool: the counts are read
    const later = pricingFiguresOfRecord({
      ...RECORD,
      counts: { ...RECORD.counts, recoveries: 400 },
    });
    expect(later.committedPrizePoolCents!).toBeGreaterThan(f.committedPrizePoolCents!);
  });

  it('recorded figures are kept, a regular event is left alone, a hand with no record is missing', () => {
    const recorded = {
      committedPrizePoolCents: 77_700,
      dueAddOnPricingPoolCents: 88_800,
      dueAddOnChips: 9_000,
      finalPoolCentsPerChip: 0.5,
    };
    const hr = hand(true, recorded);
    const st = stateAt(hr, nodeOf(hr));
    expect(installReplayPricing(st, new ReplayPricingAsOf(FILE), HAND)).toBe('recorded');
    expect(tournamentOf(st)).toMatchObject(recorded);

    const regular = hand(false);
    const sr = stateAt(regular, nodeOf(regular));
    expect(installReplayPricing(sr, new ReplayPricingAsOf(FILE), HAND)).toBe('not_bounty');
    for (const k of PRICING_FIGURE_KEYS) expect(tournamentOf(sr)[k]).toBe(undefined);

    const h = hand(true);
    const other = stateAt(h, nodeOf(h));
    expect(installReplayPricing(other, new ReplayPricingAsOf({ ...FILE, hands: {} }), HAND)).toBe(
      'missing'
    );
    for (const k of PRICING_FIGURE_KEYS) expect(tournamentOf(other)[k]).toBe(undefined);
  });

  it('a file that is not a pricing file, or a malformed record, is refused whole', () => {
    expect(() => new ReplayPricingAsOf(null)).toThrow();
    expect(() => new ReplayPricingAsOf({ hands: { [HAND]: RECORD } })).toThrow();
    expect(() => new ReplayPricingAsOf({ schema: 'other/v1', hands: {} })).toThrow();
    for (const bad of [
      { ...RECORD, counts: { entries: 465, recoveries: -1, addOns: 0 } },
      { ...RECORD, counts: { entries: 465, recoveries: 1 } },
      { ...RECORD, seated: { seatedWithoutAddOn: 446 } },
      { ...RECORD, row: null },
    ])
      expect(
        () => new ReplayPricingAsOf({ schema: REPLAY_PRICING_SCHEMA, hands: { [HAND]: bad } })
      ).toThrow(/malformed/);
    expect(new ReplayPricingAsOf(FILE).size).toBe(1);
  });

  it('the harness installs them on every arm and refuses a node the file cannot price', () => {
    const src = readFileSync(
      new URL('../../scripts/audited-node-option-replay.ts', import.meta.url),
      'utf8'
    );
    // the flag, the per-arm installation right after the state is built, the refusal, the stated source
    expect(src).toContain("opt('pricing-asof')");
    expect(src).toMatch(
      /const st0 = stateAt\(hand, node, bountyOpts\);\s*installReplayPricing\(st0, pricingSource, hand\.handId\);/
    );
    expect(src).toMatch(
      /if \(pricingState === 'missing'\) \{\s*if \(pricingSource\) \{\s*line\.refused = 'pricing_figures_missing';/
    );
    expect(src).toContain("pricing: opt('pricing-asof') ? 'asof' : 'recorded-only'");
    expect(src).toContain('replayed WITHOUT pricing figures');
    // every stateAt of the harness is either the probe or followed by the installation
    expect(src.match(/stateAt\(hand, node, bountyOpts\)/g)).toHaveLength(2);
  });
});
