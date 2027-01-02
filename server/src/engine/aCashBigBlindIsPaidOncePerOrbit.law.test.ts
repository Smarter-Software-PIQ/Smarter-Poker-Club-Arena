/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  A CASH BIG BLIND IS PAID ONCE PER ORBIT (2026-12-26)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * PLO Strategy lane, 2026-12-22: "Cash blinds not paid once per orbit: 102 of
 * 4,077 neighbouring hand pairs. A join makes the previous big blind pay
 * again; a blind seat leaving lets a seated player skip the big blind."
 * Re-measured on production cash hands 2026-12-27 01:00-03:00 UTC (engine
 * 421d11ba, after every December fix): of 82 neighbouring pairs where one
 * player left, 24 had a player dealt in to both hands stepped over by the big
 * blind; of 108 where one player arrived, 3 had the same big blind twice
 * running and 2 an arrival posting the small blind without an entry post.
 *
 * The cause was one line of arithmetic. A cash table walked the BUTTON one
 * occupied seat clockwise and derived both blinds from it (the moving
 * button). That is exact only while the roster stands still around the
 * blinds:
 *
 *   button 6 / small 7 / big 8, seat 7 leaves (hand 9d033ca8 -> 769a1a25):
 *     the walk put the button on 8, the small blind on 9, the big blind on 1.
 *     Seat 9 was due the big blind and posted the small blind, then took the
 *     button: it never paid a big blind that orbit;
 *   button 8 / small 9 / big 2, seat 1 dealt back in (hand 81754ae6 ->
 *     831b1803): the walk put the button on 9 and the small blind on 1, so
 *     seat 2 posted the big blind twice running.
 *
 * The fix anchors the cash rotation on the BIG blind (cashBlindPositions in
 * deadButton.ts): it advances exactly one occupied seat past the seat that
 * posted it last hand, the small blind is the occupied seat before it and the
 * button the button-eligible seat before that. Both are always live seats, so
 * there is never a dead button or a dead small blind on a cash table.
 *
 * Every case below fails on the walked button and passes on the anchor. The
 * last block deals 400 hands through the REAL deal (ServerTableEngine
 * .dealHand to the HandController, blinds read off FORCED_BETS_POSTED) with
 * random arrivals and departures, people and horses alike, and asserts the
 * orbit law on every neighbouring pair.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cashBlindPositions } from './deadButton.js';

vi.mock('../services/supabase/client.js', () => ({ supabase: {}, maintenanceSupabase: {} }));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));
const { ServerTableEngine } = await import('./ServerTableEngine.js');

const SB = 50;
const BB = 100;
const engines: any[] = [];
afterEach(() => {
  for (const e of engines.splice(0)) e.preciseTimer.dispose();
});

function seatRow(seat: number, user = `u${seat}`, isHorse = seat % 2 === 0) {
  return {
    seat_number: seat,
    user_id: user,
    username: user,
    stack: 10_000,
    is_horse: isHorse,
    occupancy_id: `occupancy-${user}`,
    seat_id: `00000000-0000-4000-8000-0000000000${String(seat).padStart(2, '0')}`,
    seat_joined_at: '2026-12-26T00:00:00.000Z',
  };
}

function cashEngine(last: { button: number; smallBlind: number; bigBlind: number }) {
  const engine = new ServerTableEngine('cash-blind-orbit') as any;
  engines.push(engine);
  engine.tableInfo = {
    id: 'cash-blind-orbit',
    game_variant: 'plo4',
    game_type: 'cash',
    tournament_id: null,
    small_blind: SB,
    big_blind: BB,
    ante: 0,
  };
  engine.takePreparedHandNumber = () => 123;
  engine.bombPotSchedPersistedJson = 'null';
  engine.lastButtonSeat = last.button;
  engine.lastSmallBlindSeat = last.smallBlind;
  engine.lastBigBlindSeat = last.bigBlind;
  engine.disconnectEngine.isSittingOut = () => false;
  return engine;
}

/** Deal one hand for real and read who posted off the forced-bet record. */
async function dealOne(engine: any, players: ReturnType<typeof seatRow>[]) {
  const stop = new Error('hand controller built');
  engine.fetchTimeBankExtras = () => {
    throw stop;
  };
  engine.seatedPlayers = players;
  for (const p of players) engine.dealtInUserIds.add(p.user_id);
  await expect(engine.dealHand(players)).rejects.toBe(stop);
  const hc = engine.handController;
  const posted: Array<{ seat: number; kind: string; amount: number }> = [];
  hc.onEvent((ev: any) => {
    if (ev.type === 'FORCED_BETS_POSTED') posted.push(...ev.postings);
  });
  hc.start();
  const sb = posted.filter((p) => p.kind === 'sb');
  const bb = posted.filter((p) => p.kind === 'bb');
  expect(bb).toHaveLength(1);
  expect(sb).toHaveLength(1); // a cash table never leaves a small blind dead
  expect(bb[0].amount).toBe(BB);
  expect(sb[0].amount).toBe(SB);
  // The controller rotated nothing of its own: the hand was told the seats.
  engine.lastBigBlindSeat = bb[0].seat;
  engine.lastSmallBlindSeat = sb[0].seat;
  engine.lastButtonSeat = hc.getDealerSeat();
  return { button: hc.getDealerSeat(), sb: sb[0].seat, bb: bb[0].seat };
}

const seats = (...n: number[]) => n.map((s) => seatRow(s));

describe('a blind seat leaving never lets a seated player skip the big blind', () => {
  it('the small blind leaves (production 9d033ca8 -> 769a1a25)', async () => {
    const engine = cashEngine({ button: 5, smallBlind: 6, bigBlind: 7 });
    expect(await dealOne(engine, seats(1, 2, 3, 4, 5, 6, 7, 8, 9))).toEqual({
      button: 6,
      sb: 7,
      bb: 8,
    });
    // The walked button gave 8 / 9 / 1: seat 9 skipped its big blind.
    expect(await dealOne(engine, seats(1, 2, 3, 4, 5, 6, 8, 9))).toEqual({
      button: 6,
      sb: 8,
      bb: 9,
    });
    expect(await dealOne(engine, seats(1, 2, 3, 4, 5, 6, 8, 9))).toEqual({
      button: 8,
      sb: 9,
      bb: 1,
    });
  });

  it('the big blind leaves (production ab605925 -> 13d6e9b5)', async () => {
    const engine = cashEngine({ button: 2, smallBlind: 3, bigBlind: 4 });
    expect(await dealOne(engine, seats(2, 3, 4, 5, 6, 8, 9))).toEqual({ button: 3, sb: 4, bb: 5 });
    // The walked button gave 4 / 6 / 8: seat 6 skipped its big blind.
    expect(await dealOne(engine, seats(2, 3, 4, 6, 8, 9))).toEqual({ button: 3, sb: 4, bb: 6 });
    expect(await dealOne(engine, seats(2, 3, 4, 6, 8, 9))).toEqual({ button: 4, sb: 6, bb: 8 });
  });

  it('the button leaves', async () => {
    const engine = cashEngine({ button: 1, smallBlind: 2, bigBlind: 3 });
    expect(await dealOne(engine, seats(1, 2, 3, 4, 5, 6))).toEqual({ button: 2, sb: 3, bb: 4 });
    expect(await dealOne(engine, seats(1, 3, 4, 5, 6))).toEqual({ button: 3, sb: 4, bb: 5 });
  });
});

describe('a player dealt in between the blinds never makes the last big blind pay again', () => {
  it('a seat dealt back in before the big blind (production 81754ae6 -> 831b1803)', async () => {
    const engine = cashEngine({ button: 7, smallBlind: 8, bigBlind: 9 });
    expect(await dealOne(engine, seats(2, 3, 4, 5, 6, 7, 8, 9))).toEqual({
      button: 8,
      sb: 9,
      bb: 2,
    });
    // Seat 1 is dealt in again. The walked button gave 9 / 1 / 2: seat 2
    // posted the big blind twice running and seat 1 came in as small blind.
    const got = await dealOne(engine, seats(1, 2, 3, 4, 5, 6, 7, 8, 9));
    expect(got.bb).toBe(3);
    expect(got.sb).toBe(2);
  });

  it('a seat dealt in between the small blind and the big blind (production 585078da -> 5ce9be7c)', async () => {
    const engine = cashEngine({ button: 3, smallBlind: 4, bigBlind: 5 });
    expect(await dealOne(engine, seats(1, 2, 3, 4, 5))).toEqual({ button: 4, sb: 5, bb: 1 });
    // Seat 6 is dealt in. The walked button gave 5 / 6 / 1.
    const got = await dealOne(engine, seats(1, 2, 3, 4, 5, 6));
    expect(got.bb).toBe(2);
    expect(got.sb).toBe(1);
  });
});

describe('the entry gate and the release agree with the anchor', () => {
  it('a waiting player is released exactly when the big blind reaches their seat', () => {
    const engine = cashEngine({ button: 4, smallBlind: 5, bigBlind: 1 });
    engine.seatedPlayers = seats(1, 2, 3, 4, 5, 6);
    for (const p of engine.seatedPlayers)
      if (p.seat_number !== 2) engine.dealtInUserIds.add(p.user_id);
    engine.waitingForBB.add('u2');
    expect(engine.getBBSeatIndex()).toBe(2);
    engine.waitingForBB.clear();
    engine.waitingForBB.add('u6');
    expect(engine.getBBSeatIndex()).toBe(2);
  });

  it('a post to enter from behind the button is held, never dealt behind the blinds', () => {
    // Button 4 (a veteran), small blind 6, big blind 1: seat 5 is a newcomer
    // between the button and the small blind.
    const engine = cashEngine({ button: 3, smallBlind: 4, bigBlind: 6 });
    engine.seatedPlayers = seats(1, 3, 4, 5, 6);
    for (const p of engine.seatedPlayers)
      if (p.seat_number !== 5) engine.dealtInUserIds.add(p.user_id);
    engine.persistEntryHold = () => undefined;
    engine.waitingForBB.add('u5');
    expect(engine.getButtonSeatIndex('u5')).toBe(4);
    expect(engine.getSBSeatIndex('u5')).toBe(6);
    const answer = engine.postBBToEnter('u5');
    expect(answer.deferred).toBe(true);
    expect(engine.postingBBToEnter.has('u5')).toBe(false);
  });

  /** Seat 3 posts to enter after button 2 / small 4 / big 5 (production c8620558). */
  function entrantAdmitted(isHorse = false) {
    const engine = cashEngine({ button: 2, smallBlind: 4, bigBlind: 5 });
    const roster = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((s) => seatRow(s, `u${s}`, isHorse));
    engine.seatedPlayers = roster;
    for (const p of roster) if (p.seat_number !== 3) engine.dealtInUserIds.add(p.user_id);
    engine.persistEntryHold = vi.fn();
    engine.waitingForBB.add('u3');
    // With seat 5 still there the next blinds are button 4 / small 5 / big 6:
    // seat 3 is clear of them and the post is taken.
    expect(engine.postBBToEnter('u3').deferred).toBeUndefined();
    expect(engine.postingBBToEnter.has('u3')).toBe(true);
    return { engine, roster };
  }

  /** The seats the REAL deal puts in the hand, and who posts what. */
  async function dealRoster(engine: any, players: ReturnType<typeof seatRow>[]) {
    const stop = new Error('hand controller built');
    engine.fetchTimeBankExtras = () => {
      throw stop;
    };
    await expect(engine.dealHand(players)).rejects.toBe(stop);
    const posted: Array<{ seat: number; kind: string }> = [];
    engine.handController.onEvent((ev: any) => {
      if (ev.type === 'FORCED_BETS_POSTED') posted.push(...ev.postings);
    });
    engine.handController.start();
    return {
      seats: engine.handController.getState().players.map((p: any) => p.seat),
      button: engine.handController.getDealerSeat(),
      posts: posted.map((p) => `${p.kind}@${p.seat}`).sort(),
    };
  }

  it.each([true, false])(
    'the big blind leaving after the post never deals the entrant in behind the button (production d52d77f6, horse=%s)',
    async (isHorse) => {
      const { engine, roster } = entrantAdmitted(isHorse);
      engine.seatedPlayers = roster.filter((p) => p.seat_number !== 5);
      // The roster picked before the rest still names seat 5; the deal drops it.
      const dealt = await dealRoster(engine, roster);
      expect(dealt).toEqual({
        seats: [1, 2, 4, 6, 7, 8, 9],
        button: 2,
        posts: ['bb@6', 'sb@4'],
      });
      // Held with the agreement kept, and nothing billed.
      expect(engine.waitingForBB.has('u3')).toBe(true);
      expect(engine.postBBWhenClear.has('u3')).toBe(true);
      expect(engine.persistEntryHold).toHaveBeenLastCalledWith('u3', {
        hold: 'waiting',
        agreed: true,
      });
      // The next hand (button 4 / small 6 / big 7) is clear of seat 3.
      engine.lastButtonSeat = 2;
      engine.lastSmallBlindSeat = 4;
      engine.lastBigBlindSeat = 6;
      expect(engine.postBBToEnter('u3').deferred).toBeUndefined();
      expect(engine.holdMisplacedEntrants(engine.seatedPlayers)).toEqual(engine.seatedPlayers);
    }
  );

  it('an entrant whose seat is still clear is dealt in and posts', async () => {
    const { engine, roster } = entrantAdmitted();
    const dealt = await dealRoster(engine, roster);
    expect(dealt.seats).toContain(3);
    expect(dealt.button).toBe(4);
    expect(dealt.posts.filter((p: string) => p.endsWith('@3'))).toHaveLength(1);
  });

  it('an entrant is not held when that would leave too few players to deal', () => {
    const { engine, roster } = entrantAdmitted();
    engine.tableInfo.auto_start_players = 8;
    const left = roster.filter((p) => p.seat_number !== 5);
    expect(engine.holdMisplacedEntrants(left)).toEqual(left);
    expect(engine.waitingForBB.has('u3')).toBe(false);
  });

  /** Seats 3 and 4 arrive from another table after button 5 / small 6 / big 7. */
  function movedArrivals(isHorse: boolean) {
    const engine = cashEngine({ button: 5, smallBlind: 6, bigBlind: 7 });
    const roster = [1, 2, 3, 4, 5, 6, 7].map((s) => ({
      ...seatRow(s, `u${s}`, isHorse),
      entry_hold: s === 3 || s === 4 ? 'moved' : null,
    }));
    engine.seatedPlayers = roster;
    for (const p of roster) if (!p.entry_hold) engine.dealtInUserIds.add(p.user_id);
    engine.persistEntryHold = vi.fn();
    return { engine, roster };
  }

  it.each([true, false])(
    'players leaving never deal a moved player in behind the button (production b3c7f66e, horse=%s)',
    async (isHorse) => {
      const { engine, roster } = movedArrivals(isHorse);
      // Judged on the last hand's anchors, both arrivals are clear.
      const picked = engine.admitMovedSeats(roster);
      expect(picked).toEqual(roster);
      engine.seatedPlayers = roster.filter((p) => p.seat_number !== 5 && p.seat_number !== 6);
      const dealt = await dealRoster(engine, picked);
      expect(dealt).toEqual({ seats: [1, 2, 7], button: 2, posts: ['bb@1', 'sb@7'] });
      // Shown as waiting for the button, still marked moved, owing nothing.
      expect([...engine.waitingForButton.values()]).toEqual(['u3', 'u4']);
      for (const user of ['u3', 'u4']) {
        expect(engine.waitingForBB.has(user)).toBe(false);
        expect(engine.postBBWhenClear.has(user)).toBe(false);
        expect(engine.postingBBToEnter.has(user)).toBe(false);
      }
      expect(engine.persistEntryHold).not.toHaveBeenCalled();
      // The next hand follows button 2 / big 1: the moved-seat rule, unchanged,
      // keeps them out once more. After button 7 / big 2 they are dealt in.
      const present = engine.seatedPlayers;
      const after = (button: number, smallBlind: number, bigBlind: number) => {
        engine.lastButtonSeat = button;
        engine.lastSmallBlindSeat = smallBlind;
        engine.lastBigBlindSeat = bigBlind;
        return engine
          .holdMisplacedEntrants(engine.admitMovedSeats(present))
          .map((p: any) => p.seat_number);
      };
      expect(after(2, 7, 1)).toEqual([1, 2, 7]);
      expect(after(7, 1, 2)).toEqual([1, 2, 3, 4, 7]);
    }
  );

  it('a moved player whose seat is clear is dealt in at once and posts nothing', async () => {
    const { engine, roster } = movedArrivals(true);
    const dealt = await dealRoster(engine, engine.admitMovedSeats(roster));
    expect(dealt).toEqual({
      seats: [1, 2, 3, 4, 5, 6, 7],
      button: 6,
      posts: ['bb@1', 'sb@7'],
    });
  });

  it('a moved player on the big blind is dealt in and posts it', async () => {
    const { engine, roster } = movedArrivals(true);
    engine.seatedPlayers = roster.filter((p) => p.seat_number > 2);
    const dealt = await dealRoster(engine, roster);
    expect(dealt.seats).toEqual([3, 4, 5, 6, 7]);
    expect(dealt.posts).toEqual(['bb@3', 'sb@7']);
  });

  it('a moved player is not held when that would leave too few players to deal', () => {
    const { engine, roster } = movedArrivals(true);
    engine.tableInfo.auto_start_players = 5;
    const left = roster.filter((p) => p.seat_number !== 5 && p.seat_number !== 6);
    expect(engine.holdMisplacedEntrants(left)).toEqual(left);
  });

  it('a horse and a person in the same chair are treated identically', () => {
    const results = [true, false].map((isHorse) => {
      const engine = cashEngine({ button: 5, smallBlind: 6, bigBlind: 7 });
      const roster = [1, 2, 3, 4, 5, 6, 8, 9].map((s) => seatRow(s, `u${s}`, isHorse));
      for (const p of roster) engine.dealtInUserIds.add(p.user_id);
      return engine.predictBlindSeats(roster);
    });
    expect(results[0]).toEqual(results[1]);
  });
});

describe('the orbit law over 400 random hands through the real deal', () => {
  it('the big blind moves exactly one seat among players dealt in to both hands', async () => {
    let state = 0x2026_1226;
    const rand = () => {
      state = (state * 1103515245 + 12345) & 0x7fffffff;
      return state / 0x7fffffff;
    };
    const engine = cashEngine({ button: 1, smallBlind: 2, bigBlind: 3 });
    let occupied = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    let generation = 0;
    const users = new Map<number, string>();
    for (const s of occupied) users.set(s, `u${s}-0`);
    let previous: { bb: number; sb: number; seats: number[] } | null = null;
    let violations = 0;
    for (let hand = 0; hand < 400; hand++) {
      const r = rand();
      if (r < 0.15 && occupied.size > 3) {
        const list = [...occupied];
        occupied.delete(list[Math.floor(rand() * list.length)]);
      } else if (r < 0.3 && occupied.size < 9) {
        const empty = [1, 2, 3, 4, 5, 6, 7, 8, 9].filter((s) => !occupied.has(s));
        const seat = empty[Math.floor(rand() * empty.length)];
        occupied.add(seat);
        users.set(seat, `u${seat}-${++generation}`);
      }
      occupied = new Set([...occupied].sort((a, b) => a - b));
      const roster = [...occupied].map((s) => seatRow(s, users.get(s)!, rand() < 0.5));
      const got = await dealOne(engine, roster);
      const now = [...occupied];
      if (previous) {
        const both = now.filter((s) => previous!.seats.includes(s));
        // The seat the big blind is owed by: the first continuing seat after
        // the last big blind, or an arrival who sits before it.
        const after = (from: number, list: number[]): number =>
          list.find((s) => s > from) ?? list[0];
        const owed = after(previous.bb, both);
        const arrivalsBefore = now.filter(
          (s) =>
            !previous!.seats.includes(s) &&
            (owed > previous!.bb ? s > previous!.bb && s < owed : s > previous!.bb || s < owed)
        );
        const expected: number = arrivalsBefore.length > 0 ? after(previous.bb, now) : owed;
        if (got.bb !== expected) violations++;
        if (got.bb === previous.bb) violations++;
      }
      previous = { bb: got.bb, sb: got.sb, seats: now };
    }
    expect(violations).toBe(0);
  });
});

describe('cashBlindPositions, the pure rule', () => {
  it('stands down heads-up and with no previous big blind', () => {
    expect(cashBlindPositions([1, 2], [1, 2], 1)).toBeNull();
    expect(cashBlindPositions([1, 2, 3], [1, 2, 3], 0)).toBeNull();
  });
  it('never names a newcomer the button while a veteran is free', () => {
    expect(cashBlindPositions([1, 2, 3, 4, 5], [1, 3, 4, 5], 3)).toEqual({
      button: 1,
      smallBlindSeat: 3,
      smallBlind: 3,
      bigBlind: 4,
    });
  });
});
