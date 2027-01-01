/**
 * LAW (2026-12-28, shared memory swarm): AN OMAHA READER OF THE LIFETIME HUD PACKET THAT WAS BUILT FOR CASH MOVES NO
 * TOURNAMENT DECISION, WHATEVER THE PACKET SAYS.
 *
 * Until 2026-12-28 no Omaha tournament decision could hold a packet, so nothing had ever tried the cash readers there.
 * HUD_OMAHA_TOURNAMENT_CONSUMERS opens that road: the first tournament reader that adds its name brings the packet to
 * every Omaha tournament decision, in front of every cash reader that is on. Here every name of HUD_OMAHA_CONSUMERS is
 * on at once (a new cash reader is covered by adding its name) and every opponent carries an extreme record: each
 * statistic at 95%, then at 5%, over 300 chances. Opponent memory is ON: with it off the readers do not look at the
 * packet at all, in cash either, and "nothing changed" would prove nothing. The cash nodes are the control.
 * The record also reaches the brain by a second road, the providers the decision worker installs at start
 * (installOmahaTurn4bHudProviders: the lifetime street record and the c-bet raise record, both read from the packet).
 * They are installed here as the worker installs them; the first version of this law left them out, so it never tried
 * the readers behind them. The second control says they carry decisions in cash.
 * The same question with every Omaha option on, over 3,934 recorded tournament nodes: 0 changed; over 697 cash nodes:
 * 270 and 140 changed.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  HUD_OMAHA_CONSUMERS,
  HUD_OMAHA_TOURNAMENT_CONSUMERS,
} from '../services/OpponentHudStore.js';
import {
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintAction,
  type ExtractedHand,
} from './HorseComplaintReplay.js';
import { HorseMind } from './HorseMind.js';
import { setOmahaCbetRaiseRecordProvider } from './HorseOmahaCbetRaisePriced.js';
import { buildHudPacket, clearDecisionHud, installDecisionHud } from './opponentHud/OpponentHud.js';
import { installOmahaTurn4bHudProviders } from './opponentHud/OmahaTurn4bHudProviders.js';
import { HUD_STATS, emptyHudProfile, type HudFamily } from './opponentHud/OpponentHudProfile.js';

const AT = 1_800_000_000_000;
const SEEDS = [1, 7];
/** every cash reader on; one that is also a tournament reader is that reader's own test's business */
const CASH_READERS: Record<string, boolean> = { mind: true };
for (const o of HUD_OMAHA_CONSUMERS)
  if (o === 'omahaOpponentLifetimeHud' || !HUD_OMAHA_TOURNAMENT_CONSUMERS.includes(o))
    CASH_READERS[o] = true;
/** the options that read the record through the providers: no packet list names them */
const PROVIDER_READERS = [
  'omahaStabDefenceIsPriced',
  'omahaRiverBetFoldIsHisRecord',
  'omahaStrongHandCheckIsPriced',
  'omahaCbetRaiseIsPriced',
  'omahaRiverBluffIsPricedOnPeopleFolds',
  'omahaRiverBluffIsPricedOnBlockers',
  'omahaCardImpact',
  'omahaFacingBetEv',
  'omahaFacingBetPriorIsPeopleMeasured',
  'omahaRiverBetPriorReadsHisFrequency',
];
for (const o of PROVIDER_READERS) CASH_READERS[o] = true;

/** a fixture keeps the cards of the Horses it is about; another seat's node cannot be decided again */
function hasItsCards(hand: ExtractedHand, node: ComplaintAction): boolean {
  try {
    stateAt(hand, node);
    return true;
  } catch (e) {
    if (/no hole cards for the horse/.test(String(e))) return false;
    throw e;
  }
}
/** every recorded PLO4 / PLO5 decision node of a fixture file that can be decided, however it nests its hands */
function nodesOf(file: string): Array<{ hand: ExtractedHand; node: ComplaintAction }> {
  const out: Array<{ hand: ExtractedHand; node: ComplaintAction }> = [];
  const walk = (x: unknown): void => {
    if (!x || typeof x !== 'object') return;
    const h = x as Partial<ExtractedHand>;
    if (Array.isArray(h.actions) && h.players && h.variant) {
      if (h.variant === 'plo4' || h.variant === 'plo5')
        for (const node of h.actions as ComplaintAction[])
          if (node.publicNode && hasItsCards(h as ExtractedHand, node))
            out.push({ hand: h as ExtractedHand, node });
      return;
    }
    for (const v of Object.values(x)) walk(v);
  };
  walk(JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8')));
  return out;
}
/** the decisions at this node without a packet and with each extreme one */
function answers(hand: ExtractedHand, node: ComplaintAction): string[] {
  const st = stateAt(hand, node);
  const live = replayProfiles(st.pn.mode).find((p) => p.live)!;
  return [null, 0.95, 0.05].map((rate) => {
    if (rate === null) clearDecisionHud();
    else {
      const family = hand.variant as HudFamily;
      const profiles = st.gs.players
        .filter((p) => p.seat !== st.hero.seat)
        .map((p) => {
          const f = emptyHudProfile(p.user_id!, family);
          f.hands = 3000;
          f.recAt = AT;
          for (const s of HUD_STATS) {
            f.life[s] = [300, 300 * rate];
            f.rec[s] = [300, 300 * rate];
          }
          return f;
        });
      installDecisionHud(buildHudPacket(family, profiles, {}, AT, st.pn.street as 'flop'));
    }
    return JSON.stringify(replayAt(st, live, SEEDS, CASH_READERS).decisions);
  });
}
const moved = (nodes: Array<{ hand: ExtractedHand; node: ComplaintAction }>): string[] =>
  nodes
    .filter(({ hand, node }) => {
      const [none, high, low] = answers(hand, node);
      return high !== none || low !== none;
    })
    .map(({ hand, node }) => `${hand.handId} ord ${node.ord}`);

const TOURNAMENT = [
  './aTournamentTinyBetCallIsNotFolded.fixture.json',
  './theOmahaTournamentRulesHoldAfterTheFlop.fixture.json',
  './fixtures/horse-omaha-paired-fold-callable-price-plo4-flop-ce42a466.json',
  './fixtures/horse-omaha-paired-fold-callable-price-plo5-flop-61b57fd1.json',
].flatMap(nodesOf);
const CASH = nodesOf('./HorseOpponentWagerFrequency.fixture.json');

const clearProviders = (): void => {
  HorseMind.setOmahaLifetimeStreetRecordProvider(null);
  setOmahaCbetRaiseRecordProvider(null);
};

describe('the Omaha readers built for cash are silent in a tournament', () => {
  beforeEach(() => installOmahaTurn4bHudProviders());
  afterEach(() => {
    HorseMind.reset();
    clearDecisionHud();
    clearProviders();
  });
  it('the control: in cash the same readers and the same packets move decisions', () => {
    expect(moved(CASH).length).toBeGreaterThanOrEqual(5);
  }, 120_000);
  it('the second control: the providers the worker installs carry cash decisions of their own', () => {
    const withProviders = CASH.map(({ hand, node }) => answers(hand, node).join());
    clearProviders();
    const packetOnly = CASH.map(({ hand, node }) => answers(hand, node).join());
    expect(withProviders.filter((x, i) => x !== packetOnly[i]).length).toBeGreaterThanOrEqual(1);
  }, 120_000);
  it('in a tournament no decision moves, on any street, in PLO4 and PLO5', () => {
    expect(TOURNAMENT.length).toBeGreaterThanOrEqual(15);
    expect(new Set(TOURNAMENT.map((x) => x.node.publicNode!.mode))).toEqual(
      new Set(['tournament'])
    );
    expect(new Set(TOURNAMENT.map((x) => x.node.publicNode!.street))).toEqual(
      new Set(['preflop', 'flop', 'turn', 'river'])
    );
    expect(new Set(TOURNAMENT.map((x) => x.hand.variant))).toEqual(new Set(['plo4', 'plo5']));
    expect(moved(TOURNAMENT)).toEqual([]);
  }, 120_000);
});
