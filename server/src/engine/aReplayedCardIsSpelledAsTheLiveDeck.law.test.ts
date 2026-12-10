/**
 * LAW: A REPLAYED CARD IS SPELLED AS THE LIVE DECK SPELLS IT, OR THE NODE IS REFUSED (2026-12-10).
 *
 * Live Horse decisions only ever see cards dealt by PokerEngine's Deck: rank '2'..'9', 'T', 'J', 'Q', 'K', 'A' and a
 * full suit name (a recovered deck holding anything else throws). The Hold'em all-in call price
 * (holdemRangeEquity's cardId) places only that spelling. A replay job built by a script that re-dealt hero cards
 * from a deck spelling the ten '10' handed '10' straight to the brain: the price returned null, the spot was
 * "unpriced" in every arm (off included), and the replay graded a decision live never makes. HorseComplaintReplay
 * now spells every card once, when the node is built (replayCard), and refuses any card the evaluator still
 * cannot place, a repeated hole card and a hole card on the board, so no replayed node can come back silently
 * unpriced.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { HorseMind } from './HorseMind.js';
import {
  horseNodes,
  parseBoard,
  replayAt,
  replayCard,
  replayCards,
  replayProfiles,
  stateAt,
  type ComplaintFixture,
} from './HorseComplaintReplay.js';
import { holdemRangeEquity, holdemTopRange } from './HorseHoldemTournamentAllInCall.js';
import { Deck, RANKS, SUITS } from './PokerEngine.js';
import FIXTURE from './horseComplaints/tt-heads-up-opener-folds-to-an-all-in-3-bet.fixture.json';
import type { Card } from '../types.js';

const FX = FIXTURE as unknown as ComplaintFixture;
const SEEDS = [1, 7, 42];
const ON = { holdemTournamentAllInCallIsPriced: true };
const UNPRICED = 'holdem_tournament_all_in_call_unpriced_seen';
const PRICED = /^holdem_tournament_all_in_call_priced_(call|fold)_seen$/;

/** The TT fixture with the hero's tens spelled by a job script (rank and suit as given). */
function withHole(hole: unknown[]): ComplaintFixture {
  const fx = structuredClone(FX) as ComplaintFixture;
  (fx.hole as Record<string, unknown>)['2'] = hole;
  return fx;
}
const facingJam = (fx: ComplaintFixture) => horseNodes(fx).find((n) => n.ord === 5)!;

describe('law: a replayed card is spelled as the live deck spells it, or the node is refused', () => {
  afterEach(() => HorseMind.reset());

  it('every card the live deck deals replays as itself, and the all-in price can place it', () => {
    const dealt = new Deck().deal(52);
    expect(dealt).toHaveLength(52);
    for (const c of dealt) expect(replayCard(c)).toEqual({ rank: c.rank, suit: c.suit });
    const range = [holdemTopRange(0.3)];
    for (let i = 0; i < 52; i += 2) {
      const hero = replayCards([dealt[i], dealt[i + 1]], 'pair');
      expect(holdemRangeEquity(hero, [], range, 1, 50)).not.toBeNull();
    }
  });

  it("a ten spelled '10' (or a lower-case rank, or a suit letter) replays as the live deck's 'T'", () => {
    expect(replayCard({ rank: '10', suit: 'hearts' })).toEqual({ rank: 'T', suit: 'hearts' });
    expect(replayCard({ rank: 't', suit: 'h' })).toEqual({ rank: 'T', suit: 'hearts' });
    expect(replayCard({ rank: 'a', suit: 'Spades' })).toEqual({ rank: 'A', suit: 'spades' });
    for (const r of RANKS)
      for (const s of SUITS) expect(replayCard({ rank: r, suit: s })).toEqual({ rank: r, suit: s });
    expect(parseBoard('Td6cJc')).toEqual([
      { rank: 'T', suit: 'diamonds' },
      { rank: '6', suit: 'clubs' },
      { rank: 'J', suit: 'clubs' },
    ]);
  });

  it('a card the evaluator cannot place is refused, never passed on', () => {
    for (const bad of [
      { rank: '1', suit: 'hearts' },
      { rank: 'X', suit: 'hearts' },
      { rank: '11', suit: 'hearts' },
      { rank: 'T', suit: 'stars' },
      { rank: '', suit: '' },
      null,
    ])
      expect(() => replayCard(bad)).toThrow(/unplaceable replay card/);
    expect(() => parseBoard('Xd6c')).toThrow(/unplaceable replay card/);
    expect(() => parseBoard('10d6c')).toThrow();
  });

  it("the TT all-in node replays identically with tens spelled 'T' and '10', and is PRICED, never unpriced", () => {
    const asDeck = withHole([
      { rank: 'T', suit: 'hearts' },
      { rank: 'T', suit: 'clubs' },
    ]);
    const asTen = withHole([
      { rank: '10', suit: 'hearts' },
      { rank: '10', suit: 'clubs' },
    ]);
    const a = stateAt(asDeck, facingJam(asDeck));
    const b = stateAt(asTen, facingJam(asTen));
    expect(b.hero.cards).toEqual(a.hero.cards);
    expect(b.hero.cards.every((c: Card) => c.rank === 'T')).toBe(true);
    const prof = replayProfiles('tournament').find((p) => p.live)!;
    const ra = replayAt(a, prof, SEEDS, ON);
    const rb = replayAt(b, prof, SEEDS, ON);
    expect(rb.decisions).toEqual(ra.decisions);
    expect(rb.receipts).toEqual(ra.receipts);
    expect(rb.receipts[UNPRICED] ?? 0).toBe(0);
    expect(Object.keys(rb.receipts).some((k) => PRICED.test(k))).toBe(true);
  });

  it('a repeated hole card, or a hole card on the board, refuses the node', () => {
    const dup = withHole([
      { rank: 'T', suit: 'hearts' },
      { rank: '10', suit: 'hearts' },
    ]);
    expect(() => stateAt(dup, facingJam(dup))).toThrow(/appears twice: refused/);
    const fx = withHole([
      { rank: 'T', suit: 'hearts' },
      { rank: 'T', suit: 'clubs' },
    ]);
    const node = structuredClone(facingJam(fx));
    node.publicNode!.boards = ['Th2c3d'];
    expect(() => stateAt(fx, node)).toThrow(/is on the board: refused/);
  });
});
