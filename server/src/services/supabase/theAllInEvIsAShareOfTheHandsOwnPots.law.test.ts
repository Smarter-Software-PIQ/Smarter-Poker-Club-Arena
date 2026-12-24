/**
 * LAW: THE ALL-IN EV OF A SEAT IS HIS SHARE OF THE HAND'S OWN POTS (2026-12-22).
 *
 * ca_hand_facts.ev_returned is the stored all-in equity times the chips the
 * seat could win. The equity is priced on the engine's pots (calculatePots:
 * live chips in layers, dead money under them). Until 2026-12-22 the chips were
 * a total the facts writer rebuilt for itself from each seat's TOTAL chips, and
 * a total includes dead money: 1,873 of 8,901 all-in rows in one week of hands
 * with a person were wrong, every one in a pot holding a big-blind ante or a
 * dead post (integrity25 finding 4, lead-24 audit of Dec 15-22). No chip moved;
 * the luck-adjusted results read tournament Horses 0.084 big blinds per all-in
 * row too low.
 *
 * What this pins, on fifteen recorded Horse-only hands (no person was dealt in;
 * seats, not accounts), thirteen with dead money and two without:
 *  1. the engine's pot partition of the hand is the recorded one;
 *  2. the facts writer's expected return is the recorded equity times the pots
 *     the seat can win, where "the pots he can win" is recomputed HERE from the
 *     posts and wagers alone (never from the engine's partition);
 *  3. on every hand that went all-in after the flop, the expected return equals
 *     an INDEPENDENT ENUMERATION of every runout: this file's own five-card
 *     ranking, its own side pots, no code shared with the engine;
 *  4. the expected returns of an all-in add up to the pot less the hand's fees;
 *  5. the number stored before the fix is NOT that number on the ante hands and
 *     IS on the hands without dead money (the defect, kept as a witness);
 *  6. an all-in whose pots are missing or do not account for the chips stores
 *     its equity and no expected return, and says so.
 *
 * If you are here because you changed how pots are built or how the all-in
 * equity is priced: the two must change together, and this must stay green.
 * Never give the facts writer a total of its own again.
 */
import { describe, expect, it, vi } from 'vitest';

const reportError = vi.fn();
vi.mock('./client.js', () => ({
  supabase: {
    from: vi.fn(() => {
      throw Error('collectOnly must not touch the database');
    }),
    rpc: vi.fn(() => {
      throw Error('collectOnly must not touch the database');
    }),
  },
  maintenanceSupabase: {},
}));
vi.mock('../errorReporter.js', () => ({ reportError, describeError: String }));

const { writeHandFacts, eligiblePotTotal, settledPotsOfTheHand } = await import('./handFacts.js');
const { calculatePots } = await import('../../engine/PokerEngine.js');
const { computeEquity } = await import('../../engine/equity/equityWorker.js');
import type { Card, SeatPlayer } from '../../types.js';
import type { HandAction, HandFactsInput } from './handFacts.js';
import recorded from './allInEvRecordedHands.fixture.json';

interface RecordedHand {
  hand: string;
  why: string;
  variant: string;
  tournament: boolean;
  progressiveBounty: boolean;
  bigBlind: number;
  buttonSeat: number;
  rake: number;
  jackpotFee: number;
  board: string[];
  boardCardsAtAllIn: number;
  dealtSeats: number[];
  seats: Array<{ seat: number; cards: string[] | null; invested: number; returned: number }>;
  /** [seat, action, amount, street, dead money] */
  actions: Array<[number, string, number, string, boolean]>;
  pots: Array<{ amount: number; eligibleSeats: number[] }>;
  winners: Array<[number, number]>;
  recorded: {
    equityBySeat: Record<string, number>;
    evReturnedBeforeTheFix: Record<string, number>;
  };
}

const HANDS = (recorded as unknown as { hands: RecordedHand[] }).hands;
const uid = (seat: number) => `seat-${seat}`;
const cents = (n: number) => Math.round(n * 100);
const SUIT: Record<string, string> = { h: 'hearts', d: 'diamonds', c: 'clubs', s: 'spades' };
const engineCard = (code: string): Card => ({ rank: code[0], suit: SUIT[code[1]] }) as Card;

/** The seats priced by the all-in equity, ascending. */
const runoutSeats = (h: RecordedHand) =>
  Object.keys(h.recorded.equityBySeat)
    .map(Number)
    .sort((a, b) => a - b);
const folded = (h: RecordedHand) =>
  new Set(h.actions.filter((a) => a[1] === 'fold').map((a) => a[0]));
const deadBySeat = (h: RecordedHand) => {
  const dead = new Map<number, number>();
  for (const [seat, , amount, , isDead] of h.actions)
    if (isDead) dead.set(seat, (dead.get(seat) ?? 0) + cents(amount));
  return dead;
};
const hasDeadMoney = (h: RecordedHand) => deadBySeat(h).size > 0;
/** Winners are paid after the hand's fees; the facts writer scales by this. */
const paidShare = (h: RecordedHand) =>
  h.winners.reduce((s, w) => s + cents(w[1]), 0) /
  h.seats.reduce((s, p) => s + cents(p.invested), 0);

// ── This file's own account of the chips (cents). Nothing below reads the engine. ──

/** Each seat's live chips: what it put in less its dead money. */
function liveChips(h: RecordedHand): Map<number, number> {
  const dead = deadBySeat(h);
  return new Map(h.seats.map((s) => [s.seat, cents(s.invested) - (dead.get(s.seat) ?? 0)]));
}

/**
 * The side pots of an all-in: one layer per distinct live stake of a seat still
 * in, each layer holding what every seat (folded or not) put in at that depth;
 * the dead money lies under the first layer.
 */
function ownPots(h: RecordedHand): Array<{ chips: number; seats: number[] }> {
  const live = liveChips(h);
  const out = folded(h);
  const inSeats = [...live.keys()].filter((s) => !out.has(s));
  const deadPool = [...deadBySeat(h).values()].reduce((s, v) => s + v, 0);
  const levels = [...new Set(inSeats.map((s) => live.get(s)!).filter((v) => v > 0))].sort(
    (a, b) => a - b
  );
  const pots: Array<{ chips: number; seats: number[] }> = [];
  let below = 0;
  for (const level of levels) {
    let chips = 0;
    for (const v of live.values()) chips += Math.min(v, level) - Math.min(v, below);
    pots.push({ chips, seats: inSeats.filter((s) => live.get(s)! >= level) });
    below = level;
  }
  pots[0].chips += deadPool;
  // Nothing may lie above the deepest live stake of a seat still in (it was returned uncalled).
  for (const v of live.values()) expect(v).toBeLessThanOrEqual(below);
  return pots;
}

/** The chips one seat can win: the dead money plus what each seat matched of his live stake. */
function ownWinnable(h: RecordedHand, seat: number): number {
  const live = liveChips(h);
  const mine = live.get(seat)!;
  let chips = [...deadBySeat(h).values()].reduce((s, v) => s + v, 0);
  for (const v of live.values()) chips += Math.min(v, mine);
  return chips;
}

// ── This file's own poker. A five-card hand as one number; higher wins. ──

const RANKS = '23456789TJQKA';
function rankFive(cards: string[]): number {
  const ranks = cards.map((c) => RANKS.indexOf(c[0])).sort((a, b) => b - a);
  const flush = cards.every((c) => c[1] === cards[0][1]);
  const distinct = [...new Set(ranks)];
  const wheel = distinct.length === 5 && ranks[0] === 12 && ranks[1] === 3;
  const straight = distinct.length === 5 && (ranks[0] - ranks[4] === 4 || wheel);
  const count = new Map<number, number>();
  for (const r of ranks) count.set(r, (count.get(r) ?? 0) + 1);
  // Most copies first, then the higher rank: the order hands of one kind are compared in.
  const byCount = [...count.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0]).map((e) => e[0]);
  const shape = [...count.values()].sort((a, b) => b - a).join('');
  let kind: number;
  let order = byCount;
  if (straight && flush) kind = 8;
  else if (shape === '41') kind = 7;
  else if (shape === '32') kind = 6;
  else if (flush) kind = 5;
  else if (straight) kind = 4;
  else if (shape === '311') kind = 3;
  else if (shape === '221') kind = 2;
  else if (shape === '2111') kind = 1;
  else kind = 0;
  if (straight) order = [wheel ? 3 : ranks[0]];
  let score = kind;
  for (let i = 0; i < 5; i++) score = score * 13 + (order[i] ?? 0);
  return score;
}

function choose<T>(items: T[], k: number): T[][] {
  if (k === 0) return [[]];
  if (items.length < k) return [];
  const [first, ...rest] = items;
  return [...choose(rest, k - 1).map((c) => [first, ...c]), ...choose(rest, k)];
}

/** Hold'em: the best five of seven. Omaha: exactly two from the hand and three from the board. */
function bestHand(hole: string[], board: string[], omaha: boolean): number {
  let best = -1;
  if (omaha) {
    for (const two of choose(hole, 2))
      for (const three of choose(board, 3)) best = Math.max(best, rankFive([...two, ...three]));
  } else {
    for (const five of choose([...hole, ...board], 5)) best = Math.max(best, rankFive(five));
  }
  return best;
}

/** Expected chips (cents) of every all-in seat over every runout, on this file's pots. */
function enumerateRunouts(h: RecordedHand): Map<number, number> {
  const omaha = h.variant.startsWith('plo');
  const seats = runoutSeats(h);
  const hole = new Map(seats.map((s) => [s, h.seats.find((p) => p.seat === s)!.cards!]));
  const board = h.board.slice(0, h.boardCardsAtAllIn);
  const seen = new Set([...board, ...[...hole.values()].flat()]);
  const deck: string[] = [];
  for (const r of RANKS) for (const s of 'hdcs') if (!seen.has(r + s)) deck.push(r + s);
  const pots = ownPots(h);
  const total = new Map(seats.map((s) => [s, 0]));
  const runouts = choose(deck, 5 - board.length);
  for (const runout of runouts) {
    const full = [...board, ...runout];
    const score = new Map(seats.map((s) => [s, bestHand(hole.get(s)!, full, omaha)]));
    for (const pot of pots) {
      const top = Math.max(...pot.seats.map((s) => score.get(s)!));
      const winners = pot.seats.filter((s) => score.get(s) === top);
      for (const s of winners) total.set(s, total.get(s)! + pot.chips / winners.length);
    }
  }
  for (const s of seats) total.set(s, total.get(s)! / runouts.length);
  return total;
}

// ── The engine's side: the same hand through calculatePots, the equity pricer and the facts writer. ──

function enginePlayers(h: RecordedHand): SeatPlayer[] {
  const dead = deadBySeat(h);
  const out = folded(h);
  return h.seats.map(
    (s) =>
      ({
        seat: s.seat,
        user_id: uid(s.seat),
        stack: 0,
        bet: 0,
        totalInvested: s.invested,
        deadInvested: (dead.get(s.seat) ?? 0) / 100,
        cards: (s.cards ?? []).map(engineCard),
        is_folded: out.has(s.seat),
      }) as unknown as SeatPlayer
  );
}

function factsInput(h: RecordedHand, pots: HandFactsInput['pots']): HandFactsInput {
  const cardsOf = new Map(h.seats.map((s) => [s.seat, (s.cards ?? []).map(engineCard)]));
  return {
    handId: `00000000-0000-4000-8000-0000${h.hand}`,
    tableId: '20000000-0000-4000-8000-000000000025',
    clubId: '10000000-0000-4000-8000-000000000025',
    tournamentId: h.tournament ? '50000000-0000-4000-8000-000000000025' : null,
    handNumber: 1,
    gameVariant: h.variant,
    bigBlind: h.bigBlind,
    playedAt: '2026-12-22T12:00:00Z',
    buttonSeat: h.buttonSeat,
    rakeAmount: h.rake,
    boardLength: 5,
    holeCardsAll: new Map(
      h.dealtSeats.map((seat) => [uid(seat), { seat, cards: cardsOf.get(seat) ?? [] }])
    ),
    contributions: new Map(h.seats.map((s) => [uid(s.seat), s.invested])),
    allInEquity: {
      byUser: new Map(
        Object.entries(h.recorded.equityBySeat).map(([seat, eq]) => [uid(Number(seat)), eq])
      ),
      street: ['preflop', '', '', 'flop', 'turn'][h.boardCardsAtAllIn],
    },
    pots,
    winners: h.winners.map(([seat, amount]) => ({ userId: uid(seat), amount })),
    actions: h.actions.map(([seat, action, amount, stage]) => ({
      seat,
      userId: uid(seat),
      action,
      amount,
      stage,
    })) as unknown as HandAction[],
    roster: h.dealtSeats.map((seat) => ({ userId: uid(seat), isHorse: true })),
    collectOnly: true,
  };
}

const recordedPots = (h: RecordedHand) =>
  h.pots.map((p) => ({ amount: p.amount, eligible: p.eligibleSeats.map(uid) }));

async function storedRows(h: RecordedHand, pots: HandFactsInput['pots'] = recordedPots(h)) {
  const payload = await writeHandFacts(factsInput(h, pots));
  expect(payload).not.toBeNull();
  const rows = new Map<number, { all_in_equity: number | null; ev_returned: number | null }>();
  for (const f of payload!.facts as Array<Record<string, unknown>>)
    rows.set(f.seat as number, {
      all_in_equity: f.all_in_equity as number | null,
      ev_returned: f.ev_returned as number | null,
    });
  return rows;
}

describe('the all-in EV of a seat is his share of the hand\u2019s own pots', () => {
  it('reads a fixture set that includes ante hands, side pots, a bounty event, cash and Omaha', () => {
    expect(HANDS).toHaveLength(15);
    expect(HANDS.filter(hasDeadMoney)).toHaveLength(13);
    expect(HANDS.filter((h) => h.pots.length > 1).length).toBeGreaterThanOrEqual(5);
    expect(HANDS.some((h) => h.progressiveBounty)).toBe(true);
    expect(HANDS.some((h) => !h.tournament && h.rake > 0 && hasDeadMoney(h))).toBe(true);
    expect(HANDS.some((h) => h.variant === 'plo6')).toBe(true);
    expect(HANDS.filter((h) => h.boardCardsAtAllIn >= 3).length).toBeGreaterThanOrEqual(8);
    // Every card of an all-in seat is on the record: no person was dealt into any of these.
    for (const h of HANDS)
      for (const seat of runoutSeats(h))
        expect(h.seats.find((s) => s.seat === seat)!.cards!.length).toBeGreaterThanOrEqual(2);
  });

  for (const h of HANDS) {
    describe(`${h.hand}: ${h.why}`, () => {
      it('the engine partitions the chips into the recorded pots, and so does this file', () => {
        const engine = calculatePots(enginePlayers(h)).map((p) => ({
          amount: cents(p.amount),
          seats: p.eligiblePlayers.map((u) => Number(u.slice(5))).sort((a, b) => a - b),
        }));
        const onRecord = h.pots.map((p) => ({ amount: cents(p.amount), seats: p.eligibleSeats }));
        expect(engine).toEqual(onRecord);
        // This file's layers, merged where two layers have the same seats (the engine merges them).
        const own = new Map<string, number>();
        for (const p of ownPots(h)) {
          const key = p.seats.join(',');
          own.set(key, (own.get(key) ?? 0) + p.chips);
        }
        const merged = new Map<string, number>();
        for (const p of onRecord) {
          const key = p.seats.join(',');
          merged.set(key, (merged.get(key) ?? 0) + p.amount);
        }
        expect(own).toEqual(merged);
      });

      it('stores the recorded equity times the chips the seat can win', async () => {
        const rows = await storedRows(h);
        let sum = 0;
        for (const seat of runoutSeats(h)) {
          const equity = h.recorded.equityBySeat[seat];
          const row = rows.get(seat)!;
          expect(row.all_in_equity).toBe(equity);
          // The pots he can win, from the posts and wagers alone.
          expect(cents(eligiblePotTotal(uid(seat), recordedPots(h)))).toBe(ownWinnable(h, seat));
          const expected = (equity * ownWinnable(h, seat) * paidShare(h)) / 100;
          expect(Math.abs(row.ev_returned! - expected)).toBeLessThanOrEqual(0.0051);
          sum += row.ev_returned!;
        }
        // Every all-in seat's expected return together is the pot less the hand's fees.
        const paid = h.winners.reduce((s, w) => s + w[1], 0);
        expect(Math.abs(sum - paid)).toBeLessThanOrEqual(0.01 * runoutSeats(h).length);
      });

      it(
        hasDeadMoney(h)
          ? 'is not the number stored before the fix (dead money in the pot)'
          : 'is the number stored before the fix (no dead money: nothing to correct)',
        async () => {
          const rows = await storedRows(h);
          const moved = runoutSeats(h).filter(
            (seat) =>
              Math.abs(rows.get(seat)!.ev_returned! - h.recorded.evReturnedBeforeTheFix[seat]) >
              0.011
          );
          if (hasDeadMoney(h)) expect(moved.length).toBeGreaterThan(0);
          else expect(moved).toEqual([]);
        }
      );

      if (h.boardCardsAtAllIn >= 3) {
        it('equals an independent enumeration of every runout', async () => {
          const rows = await storedRows(h);
          const enumerated = enumerateRunouts(h);
          const board = h.board.slice(0, h.boardCardsAtAllIn).map(engineCard);
          const seats = runoutSeats(h);
          // The engine's own price of the same spot, on its own pots.
          const pricedByEngine = computeEquity(
            seats.map((s) => h.seats.find((p) => p.seat === s)!.cards!.map(engineCard)),
            board,
            [],
            1000,
            {
              exact: true,
              omaha: h.variant.startsWith('plo'),
              pots: calculatePots(enginePlayers(h)).map((p) => ({
                amount: p.amount,
                eligible: p.eligiblePlayers.map((u) => seats.indexOf(Number(u.slice(5)))),
              })),
            }
          );
          seats.forEach((seat, i) => {
            const chips = enumerated.get(seat)!;
            // The recorded equity and the engine's price are this file's share of the pots.
            expect(pricedByEngine[i]).toBeCloseTo(chips / ownWinnable(h, seat), 9);
            expect(h.recorded.equityBySeat[seat]).toBeCloseTo(chips / ownWinnable(h, seat), 9);
            // And the stored expected return is this file's expected chips, less the fees.
            const expected = (chips * paidShare(h)) / 100;
            expect(Math.abs(rows.get(seat)!.ev_returned! - expected)).toBeLessThanOrEqual(0.0051);
          });
        });
      }
    });
  }

  it('an all-in without pots that account for the chips stores its equity and no expected return', async () => {
    const h = HANDS.find((x) => x.hand === '030eed35')!;
    for (const pots of [
      null,
      [],
      // One pot short of the chips put in: not a full account.
      recordedPots(h).map((p) => ({ ...p, amount: p.amount - 300 })),
    ]) {
      reportError.mockClear();
      const rows = await storedRows(h, pots);
      for (const seat of runoutSeats(h)) {
        expect(rows.get(seat)!.all_in_equity).toBe(h.recorded.equityBySeat[seat]);
        expect(rows.get(seat)!.ev_returned).toBeNull();
      }
      expect(reportError).toHaveBeenCalledTimes(1);
      expect(reportError.mock.calls[0][1]).toBe('writeHandFacts.allInPotsUnavailable');
    }
    expect(settledPotsOfTheHand(recordedPots(h), 7534)).not.toBeNull();
    expect(settledPotsOfTheHand(recordedPots(h), 7234)).toBeNull();
  });

  it('the facts writer keeps no total of its own', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(new URL('./handFacts.ts', import.meta.url), 'utf8');
    // The retired rebuild: a cap of each seat's total chips by mine.
    expect(source).not.toMatch(/maxWinnable/);
    expect(source).not.toMatch(/Math\.min\(\s*other\s*,/);
    expect(source).toMatch(/eq \* eligiblePotTotal\(uid, settledPots\) \* rakeFactor/);
  });
});
