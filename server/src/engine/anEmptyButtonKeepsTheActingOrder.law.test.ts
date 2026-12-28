/**
 * LAW (PLO lead-28 worker deadbtn, 2026-12-28): who acts after whom does not depend on somebody sitting on the button.
 *
 * In about 5% of tournament hands the button is on an empty chair (TDA Rule 30, deadButton.ts). Two readers looked the
 * button up among the dealt seats and guessed when they did not find it: phase7PlayersBehind took the LOWEST dealt seat
 * for the button, and three private copies of the later-street order answered "the Horse is never in position". The gap
 * was written down on 2026-12-22 (docs/horse-root-causes.d/a-dead-small-blind-moved-every-seat-role-by-one.md) and the law
 * of that day stepped over it by name. It no longer does; this file adds the rest. One of the three copies is
 * graded code and still wrong: it is on the list of L2 as a known fault.
 *
 * L1  the judge is the engine: the order HandController really asks the seats in, before the flop and on the flop, not a
 *     second formula. Every reader agrees with it, with the button dealt in and with the button on an empty chair.
 * L2  no engine file looks the button up among the dealt seats without being on the list below with its reason: a lookup
 *     that can miss has to say what it does then.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { horseSeatRoleReads, type HorseGameStateV2 } from './HorseLogic.js';
import { HandController } from './HandController.js';
import { deadButtonPositions } from './deadButton.js';
import { actsAfterOnLaterStreets } from './HorseSeatRoles.js';
import type { HandConfig, SeatPlayer } from '../types.js';

const CHAIRS = [1, 2, 3, 4, 5, 6, 7, 8, 9];

/** One hand dealt by the engine's own controller after a hand whose blinds sat at `last`, called round to the flop. */
function played(seats: number[], last: { smallBlind: number; bigBlind: number }) {
  const rule = deadButtonPositions(seats, last)!;
  const hand = new HandController(
    {
      tableId: 't1',
      handNumber: 2,
      gameVariant: 'nlh',
      smallBlind: 50,
      bigBlind: 100,
      ante: 0,
      rakeConfig: { percent: 0, cap: 0, noFlopNoDrop: true },
      blindSeats: { smallBlind: rule.smallBlind, bigBlind: rule.bigBlind },
    } as unknown as HandConfig,
    seats.map(
      (seat) =>
        ({
          seat,
          user_id: `u${seat}`,
          username: `P${seat}`,
          stack: 10_000,
          bet: 0,
          totalInvested: 0,
          cards: [],
          is_folded: false,
          is_all_in: false,
          is_sitting_out: false,
        }) as unknown as SeatPlayer
    ),
    rule.button
  );
  hand.start();
  const state = (stage: 'preflop' | 'flop') => {
    const st = hand.getState();
    return {
      stateSchemaVersion: 1,
      gameVariant: 'nlh',
      gameMode: 'tournament',
      stage,
      bigBlind: 100,
      smallBlind: 50,
      pot: st.pot,
      currentBet: st.currentBet,
      communityCards: [],
      dealerSeat: st.dealerSeat,
      blindSeats: hand.getBlindSeatsSnapshot(),
      dealtSeatIds: seats,
      players: st.players.map((p) => ({ ...p, cards: [] })),
      actionHistory: [],
    } as unknown as HorseGameStateV2;
  };
  const preflop = state('preflop');
  const asked = (stage: string): number[] => {
    const order: number[] = [];
    while (hand.getState().stage === stage && order.length < seats.length) {
      const st = hand.getState();
      const seat = st.currentPlayerSeat!;
      const owes = st.currentBet > st.players.find((p) => p.seat === seat)!.bet;
      order.push(seat);
      expect(hand.performAction(seat, owes ? 'call' : 'check')).toBe(true);
    }
    return order;
  };
  const preflopOrder = asked('preflop');
  const flop = state('flop');
  return { preflop, preflopOrder, flop, flopOrder: asked('flop'), rule };
}

describe('LAW: an empty button keeps the acting order', () => {
  it('L1: every reader names the seats the engine really asks after the Horse', () => {
    const wrong: Record<string, number> = {};
    const seen = { dealtButton: 0, emptyButton: 0 };
    let k = 0;
    for (let mask = 1; mask < 1 << CHAIRS.length; mask++) {
      const seats = CHAIRS.filter((_, i) => mask & (1 << i));
      if (seats.length < 3) continue;
      for (const smallBlind of CHAIRS)
        for (const bigBlind of CHAIRS) {
          if (smallBlind === bigBlind || k++ % 3 !== 0) continue;
          const h = played(seats, { smallBlind, bigBlind });
          // a dead small blind is horseSeatRolesComeFromThePostedBlinds's own case, held by its own law
          if (h.rule.smallBlind === null) continue;
          const empty = !seats.includes(h.rule.button);
          seen[empty ? 'emptyButton' : 'dealtButton']++;
          expect(h.preflopOrder).toHaveLength(seats.length);
          expect(h.flopOrder).toHaveLength(seats.length);
          const bad = (reader: string) => {
            const name = `${reader}, button ${empty ? 'on an empty chair' : 'dealt in'}`;
            wrong[name] = (wrong[name] ?? 0) + 1;
          };
          for (const [i, seat] of h.flopOrder.entries()) {
            const after = h.flopOrder.slice(i + 1).map((s) => `u${s}`);
            const read = horseSeatRoleReads(h.flop, seat, false).actsAfter;
            if (read.sort().join() !== after.sort().join()) bad('players behind on the flop');
            for (const other of seats)
              if (
                other !== seat &&
                actsAfterOnLaterStreets(h.flop, seat, other) !== i > h.flopOrder.indexOf(other)
              )
                bad('acts after on later streets');
          }
          for (const [i, seat] of h.preflopOrder.entries()) {
            // still to speak: everybody asked later, and everybody who has not matched the bet yet
            const owes = (s: number) =>
              h.preflop.players.find((p) => p.seat === s)!.bet < h.preflop.currentBet;
            const speak = seats
              .filter((s) => s !== seat && (h.preflopOrder.indexOf(s) > i || owes(s)))
              .map((s) => `u${s}`);
            const read = horseSeatRoleReads(h.preflop, seat, false).actsAfter;
            if (read.sort().join() !== speak.sort().join()) bad('players behind before the flop');
          }
        }
    }
    expect(wrong).toEqual({});
    expect(seen.dealtButton).toBeGreaterThan(1_000);
    expect(seen.emptyButton).toBeGreaterThan(500);
  }, 120_000);

  it('L1: a straddled pot, a seat that was not dealt in and an unknown button', () => {
    // the blinds move on: the button on empty chair 5, small blind 7, big blind 8; 1 straddles, so 2 speaks first
    const { preflop } = played([1, 2, 7, 8], { smallBlind: 5, bigBlind: 7 });
    expect([preflop.dealerSeat, preflop.blindSeats]).toEqual([5, { smallBlind: 7, bigBlind: 8 }]);
    const straddled = {
      ...preflop,
      straddleActive: true,
      currentBet: 200,
      players: preflop.players.map((p) => (p.seat === 1 ? { ...p, bet: 200 } : p)),
    } as HorseGameStateV2;
    expect(horseSeatRoleReads(straddled, 2, false).actsAfter.sort()).toEqual(['u1', 'u7', 'u8']);
    expect(actsAfterOnLaterStreets(preflop, 2, 7)).toBe(true);
    expect(actsAfterOnLaterStreets(preflop, 7, 2)).toBe(false);
    expect(actsAfterOnLaterStreets(preflop, 7, 7)).toBe(false);
    expect(actsAfterOnLaterStreets(preflop, 4, 7)).toBe(false);
    expect(actsAfterOnLaterStreets(preflop, 7, 4)).toBe(false);
    expect(actsAfterOnLaterStreets({ ...preflop, dealerSeat: undefined }, 2, 7)).toBe(false);
  });
});

/** Every place that looks the button up among seats by value, directly or through a local name, and what a miss does. */
const LOOKUPS: Record<string, { count: number; why: string }> = {
  'AHoldemTournamentAllInCallIsPriced.fixtures.ts': {
    count: 1,
    why: "test spots: the spot's own button is always dealt in",
  },
  'GtoDecisionContext.ts': {
    count: 1,
    why: 'a miss gives no solver label: the solved trees hold no empty button',
  },
  'HandController.ts': {
    count: 1,
    why: 'a bomb pot with nobody on the button moves it to the next dealt seat',
  },
  'HorseAdaptiveObservation.ts': {
    count: 1,
    why: 'a miss counts the seats by physical distance from the empty button',
  },
  'HorseComplaintReplay.ts': {
    count: 1,
    why: 'replay only: a miss gives the replayed context the marks live sends with an empty button',
  },
  'HorseHoldemTournamentRaiseDefence.spots.ts': {
    count: 1,
    why: "test spots: the spot's own button is always dealt in",
  },
  'HorseHoldemTournamentReraisedOpenerAllIn.ts': {
    count: 2,
    why: 'KNOWN FAULT: a miss answers out of position. This file is the graded code of its option (no live switch row). Its Evidence MET of 2026-12-26 does not allow a switch: it priced empty-button hands wrongly. The option needs a new build and a new grade; move it to actsAfterOnLaterStreets then',
  },
  'HorseObserverReadContext.ts': {
    count: 1,
    why: 'checks that the named issue is true: the button really is on an empty chair',
  },
  'HorseTournamentContinuation.ts': {
    count: 1,
    why: 'a miss gives no continuation: the simulated street needs a dealt button',
  },
  'HorseTournamentFutureGame.ts': {
    count: 1,
    why: 'a miss refuses by name (position_unavailable): the next hands are not projected',
  },
  'HorseTournamentFutureHand.ts': {
    count: 1,
    why: 'cannot miss: the button it looks up was just moved to a dealt seat',
  },
  'ServerTableEngineDealing.ts': {
    count: 1,
    why: "the table's own first button, drawn among the dealt seats",
  },
  'ServerTableEngineTurns.ts': {
    count: 1,
    why: 'the producer that names an empty button (dead_button_atlas_unsupported)',
  },
  'TableBalancer.ts': { count: 1, why: 'a miss reads the next seat after the empty button' },
  'horseDecision/workerRuntime.ts': {
    count: 2,
    why: 'validation: a complete context with an empty button is refused',
  },
  'multiway/JointResponseOrder.ts': {
    count: 2,
    why: 'heads-up and cash hands only, where a miss is an error and throws',
  },
  'omaha/OmahaVariantLivePolicy.ts': {
    count: 1,
    why: 'validation: outside a tournament an empty button is refused',
  },
  'opponentHud/OpponentHudProfile.ts': {
    count: 2,
    why: 'a miss gives nobody the button label and keeps the order by seat number',
  },
  'plo4/Plo4LivePolicy.ts': {
    count: 3,
    why: 'validation: an empty button is accepted only in a tournament of three or more dealt',
  },
  'presentation/projectHandState.ts': {
    count: 1,
    why: 'a miss labels the seats from the blinds that were posted',
  },
  'remainingVariants/RemainingVariantLivePolicy.ts': {
    count: 1,
    why: 'validation: outside a tournament an empty button is refused',
  },
};
const BUTTON = String.raw`(?:\w+[.!?]*\.)*(?:dealerSeat|buttonSeat|dealer|button)`;
export function buttonLookups(source: string): number {
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g, "''");
  const names = [
    ...code.matchAll(
      new RegExp(String.raw`\b(?:const|let)\s+(\w+)(?:\s*:[^=;]+)?\s*=\s*${BUTTON}!?\s*;`, 'g')
    ),
  ].map((m) => m[1]!);
  const value = `(?:${[BUTTON, ...new Set(names)].join('|')})`;
  const find = [
    new RegExp(String.raw`\b(?:indexOf|includes)\(\s*${value}(?:\s+as\s+\w+)?!?\s*\)`),
    new RegExp(String.raw`\b(?:findIndex|some)\([^\n]*===\s*${value}!?\s*\)`),
  ];
  return code.split('\n').filter((l) => find.some((f) => f.test(l))).length;
}

describe('LAW: a lookup of the button among the dealt seats says what a miss does', () => {
  const found: Record<string, number> = {};
  const read = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, e.name);
      if (e.isDirectory()) read(path);
      else if (/\.ts$/.test(e.name) && !/\.test\.ts$|test-support|\.d\.ts$/i.test(e.name)) {
        const n = buttonLookups(readFileSync(path, 'utf8'));
        if (n > 0) found[relative(__dirname, path)] = n;
      }
    }
  };
  read(__dirname);

  it('L2: every lookup is on the list with its reason', () => {
    expect(found).toEqual(
      Object.fromEntries(Object.entries(LOOKUPS).map(([file, { count }]) => [file, count]))
    );
    for (const [file, { why }] of Object.entries(LOOKUPS))
      expect(why.length, file).toBeGreaterThan(20);
  });

  it('L2: the count sees the shapes that were wrong', () => {
    expect(
      buttonLookups(
        'const d = gs.dealerSeat;\nif (d === undefined || !seats.includes(d)) return false;'
      )
    ).toBe(1);
    expect(buttonLookups('const d = gs.dealerSeat;\nconst di = seats.indexOf(d);')).toBe(1);
    expect(buttonLookups('const b = dealt.findIndex((p) => p.seat === gs.dealerSeat);')).toBe(1);
    expect(buttonLookups('const ring = seatRing(gs.dealerSeat, seats);')).toBe(0);
  });
});
