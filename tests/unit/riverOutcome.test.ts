import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import {
  compareHands,
  compareLowHands,
  evaluateHand,
  evaluateOmahaHand,
  evaluateOmahaLowHand,
} from '../../server/src/engine/PokerEngine';
import type { Card as EngineCard } from '../../server/src/types';
import type { Card } from '../../src/components/table/CardImage';
import type { SeatPlayer } from '../../src/components/table/SeatSlot';
import { heroHandLabel } from '../../src/lib/heroHandLabel';
import { allInEquityBoardKey } from '../../src/lib/allInEquityDisplay';
import { remainingDeck } from '../../src/utils/equity';
import {
  riverOutcomeFixed,
  type RiverField,
} from '../../src/presentation/cardPresentation/riverOutcome';
import {
  liveRunoutViewer,
  preRiverEquity,
  viewerMaySqueeze,
  visibleStrengthBoard,
} from '../../src/presentation/cardPresentation/squeezeEligibility';
import {
  publicClaimants,
  riverFieldKey,
  useRiverOutcomeFixed,
} from '../../src/presentation/cardPresentation/useRiverOutcome';

const cards = (s: string) => s.split(' ').map((code) => ({ rank: code[0], suit: code[1] }) as Card);
const fixed = (turn: string, hands: string[], variant = 'nlh') =>
  riverOutcomeFixed({ turn: cards(turn), hands: hands.map(cards), variant });

describe('only a mathematical lock skips the peel', () => {
  it('locks a guaranteed chop, a guaranteed winner and a dead hand', () => {
    expect(fixed('Qc Js Td 2c', ['Ah Kd', 'As Kh'])).toBe(true);
    expect(fixed('Ah Kh Qh 2d', ['Jh Th', 'As Ac'])).toBe(true);
    expect(fixed('Ah Kh Qh 2d', ['As Ac', 'Jh Th'])).toBe(true);
    expect(
      viewerMaySqueeze({
        heroAllIn: true,
        isVip: true,
        settingOn: true,
        runItMultiple: false,
        bombPot: false,
        outcomeFixed: true,
      })
    ).toBe(false);
  });
  it('does not invent a side pot or exclude a real one', () => {
    const ids = ['hero', 'short', 'deep'];
    const deal = {
      turn: cards('Ah Kh Qh 2s'),
      hands: ['Qs Qd', 'Jh Th', 'As Ac'].map(cards),
      variant: 'nlh',
    };
    expect(riverOutcomeFixed({ ...deal, claimantMasks: publicClaimants(ids, [ids]) })).toBe(true);
    expect(
      riverOutcomeFixed({ ...deal, claimantMasks: publicClaimants(ids, [ids, ['hero', 'deep']]) })
    ).toBe(false);
    expect(
      riverOutcomeFixed({ ...deal, claimantMasks: publicClaimants(ids, [ids, ['short', 'deep']]) })
    ).toBe(true);
    for (const malformed of [
      null,
      [],
      [ids, ['hero', 'hero']],
      [['hero', 'short']],
      [ids, ['hero', 'unknown']],
    ]) {
      expect(publicClaimants(ids, malformed)).toBeUndefined();
    }
  });

  it('protects a one-out side pot even when the short stack owns the main pot', () => {
    expect(fixed('Ah Kh Qh 2s', ['Qs Qd', 'Jh Th', 'As Ac'])).toBe(false);
    expect(fixed('Ah Kh Qh 2s', ['Jh Th', 'Qs Qd', 'As Ac'])).toBe(true);
    expect(fixed('Ah Kh Qh 2s', ['As Ac', 'Qs Qd', 'Jh Th'])).toBe(false);
  });
  it('distinguishes an Omaha high lock from a newly qualifying low', () => {
    const hands = ['2s 2d Kc Kd', 'Ac 4d 8h 7s'];
    expect(fixed('2h 2c 3h 9s', hands, 'plo4')).toBe(true);
    for (const variant of ['plo8', 'flo8']) {
      expect(fixed('2h 2c 3h 9s', hands, variant)).toBe(false);
    }
  });
  it('rejects unknown rules, invalid fields, duplicate cards and a final board', () => {
    const hands = ['Ah Kd', 'As Kh'];
    expect(fixed('Qc Js Td 2c', hands, 'unknown')).toBe(false);
    expect(fixed('Qc Js Td 2c', hands, 'plo4')).toBe(false);
    expect(fixed('Qc Js Td 2c', hands, 'short_deck')).toBe(false);
    expect(fixed('Qc Js Td Ah', hands)).toBe(false);
    expect(fixed('Qc Js Td 2c 3c', hands)).toBe(false);
  });
});

// Independent oracle. Rank every candidate with the actual settlement
// evaluator and compare every subset directly, without the client's bitsets.
function oracle({ turn, hands, variant, claimantMasks }: RiverField) {
  const engine = (cs: Card[]) =>
    cs.map(
      ({ rank, suit }) =>
        ({
          rank,
          suit: ({ h: 'hearts', s: 'spades', d: 'diamonds', c: 'clubs' } as const)[suit],
        }) as EngineCard
    );
  const shares = new Map<number, number>();
  for (const river of remainingDeck(turn.concat(...hands), variant)) {
    const board = engine([...turn, river]);
    const high = hands.map((h) =>
      variant.startsWith('plo') || variant === 'flo8'
        ? evaluateOmahaHand(engine(h), board)
        : evaluateHand(engine(h), board, variant === 'short_deck' || variant === 'shortdeck')
    );
    const low = hands.map((h) =>
      variant === 'plo8' || variant === 'flo8' ? evaluateOmahaLowHand(engine(h), board) : null
    );
    for (let mask = 3; mask < 1 << hands.length; mask += 2) {
      if (claimantMasks && !claimantMasks.includes(mask >> 1)) continue;
      const active = hands.map((_, i) => i).filter((i) => mask & (1 << i));
      const winners = active.filter((i) =>
        active.every((j) => compareHands(high[i], high[j]) >= 0)
      );
      const lows = active.filter(
        (i) =>
          low[i] &&
          active.every((j) => !low[j] || compareLowHands(low[i]!.kickers, low[j]!.kickers) <= 0)
      );
      const share =
        ((winners.includes(0) ? 1 / winners.length : 0) +
          (lows.includes(0) ? 1 / lows.length : 0)) /
        (lows.length ? 2 : 1);
      if (shares.has(mask) && shares.get(mask) !== share) return false;
      shares.set(mask, share);
    }
  }
  return true;
}

it('compares 2048 deterministic three-way pot layouts against actual Holdem settlement', () => {
  let seed = 63742880;
  for (let sample = 0; sample < 512; sample++) {
    const deck = remainingDeck([], 'nlh');
    for (let i = deck.length - 1; i > 0; i--) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const j = Math.floor(((i + 1) * seed) / 2 ** 32);
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    const turn = deck.splice(0, 4);
    const hands = [deck.splice(0, 2), deck.splice(0, 2), deck.splice(0, 2)];
    for (const claimantMasks of [[3], [3, 1], [3, 2], [3, 1, 2]]) {
      const deal = { turn, hands, variant: 'nlh', claimantMasks };
      const actual = riverOutcomeFixed(deal);
      if (actual !== oracle(deal)) throw Error(JSON.stringify(deal));
    }
  }
}, 60000);

it('agrees with engine settlement across seeded two through nine seat fields', () => {
  let seed = 63643498;
  for (const variant of [
    'nlh',
    'holdem',
    'flh',
    'pineapple',
    'crazy_pineapple',
    'short_deck',
    'shortdeck',
    'plo',
    'plo4',
    'plo5',
    'plo6',
    'plo8',
    'flo8',
  ]) {
    const width = ['plo', 'plo8', 'flo8'].includes(variant)
      ? 4
      : variant.startsWith('plo')
        ? Number(variant.at(-1))
        : 2;
    for (let n = 2; n <= 9; n++) {
      const deck = remainingDeck([], variant);
      if (n * width + 5 > deck.length) continue;
      for (let i = deck.length - 1; i > 0; i--) {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
        const j = Math.floor(((i + 1) * seed) / 2 ** 32);
        [deck[i], deck[j]] = [deck[j], deck[i]];
      }
      const deal = {
        variant,
        turn: deck.splice(0, 4),
        hands: Array.from({ length: n }, () => deck.splice(0, width)),
      };
      expect(riverOutcomeFixed(deal), JSON.stringify(deal)).toBe(oracle(deal));
    }
  }
}, 15000);

const board = cards('Qc Js Td 2c 9h');
const field: SeatPlayer[] = ['Ah Kd', 'As Kh'].map((hand, i) => ({
  id: String(i),
  name: 'Player',
  isHero: i === 0,
  showCards: i !== 0,
  stack: i === 0 ? 20 : 0,
  status: i === 0 ? 'active' : 'all_in',
  holeCards: cards(hand),
}));

it('requires the current live viewer and the same hand and pre-river board', () => {
  expect(liveRunoutViewer(field[0], '0')).toBe(true);
  expect(liveRunoutViewer(field[0], '1')).toBe(false);
  for (const status of ['folded', 'away', 'sitting_out'])
    expect(liveRunoutViewer({ ...field[0], status }, '0')).toBe(false);
  const prior = {
    userId: '0',
    handNumber: 7,
    boardKey: allInEquityBoardKey([board.slice(0, 4)]),
    equity: 50,
  };
  expect(preRiverEquity(board, 7, '0', [prior])).toBe(prior);
  expect(preRiverEquity(board, 8, '0', [prior])).toBeUndefined();
  expect(
    preRiverEquity(board, 7, '0', [{ ...prior, boardKey: allInEquityBoardKey([board]) }])
  ).toBeUndefined();
  expect(preRiverEquity(board, 7, '0', [{ ...prior, boardKey: 'another' }])).toBeUndefined();
});

it('ignores a stale worker, never sends the river, and terminates after each proof', () => {
  const workers: FakeWorker[] = [];
  class FakeWorker {
    constructor() {
      workers.push(this);
    }
    terminate = vi.fn();
    postMessage = vi.fn();
    onmessage?: (e: { data: boolean }) => void;
  }
  vi.stubGlobal('Worker', FakeWorker);
  try {
    const key = (hand: number, b = board) => riverFieldKey('table', hand, 'nlh', b, field, 1);
    expect(key(1, board.slice(0, 4))).toBe(key(1));
    const { result, rerender, unmount } = renderHook(
      (hand: number) => useRiverOutcomeFixed(key(hand)),
      { initialProps: 1 }
    );
    expect(workers[0].postMessage).toHaveBeenCalledWith({
      variant: 'nlh',
      turn: board.slice(0, 4),
      hands: field.map((p) => p.holeCards),
    });
    rerender(2);
    expect(workers[0].terminate).toHaveBeenCalledOnce();
    act(() => workers[0].onmessage?.({ data: true }));
    expect(result.current).toBe(false);
    act(() => workers[1].onmessage?.({ data: true }));
    expect(result.current).toBe(true);
    expect(workers[1].terminate).toHaveBeenCalledOnce();
    rerender(3);
    expect(result.current).toBe(false);
    unmount();
    expect(workers[2].terminate).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('keeps the made hand, history and replay private until this viewer sees the fifth card', () => {
  const hole = cards('9d 9c');
  const label = (held: boolean) => heroHandLabel(hole, [visibleStrengthBoard(board, held)], 'nlh');
  expect(label(true)).toBe('Pair');
  expect(label(false)).toBe('Three of a Kind');
  const page = readFileSync('src/pages/TablePage.tsx', 'utf8');
  expect(page).toContain('visibleStrengthBoard(tableState.communityCards, squeezeHolding)');
  expect(page.match(/\? visibleHandHistory/g)).toHaveLength(2);
  expect(page).toContain('h.handNumber !== tableState.handNumber');
});
