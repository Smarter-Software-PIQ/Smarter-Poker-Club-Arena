/**
 * The grading harness's record seam (HorseGradeRecordFeed, test support): a hand applied through the seam is the
 * hand the production writer functions apply, the packet is OpponentHudStore.recordPacketFor's read of those rows,
 * and only a showdown reveal (never a folded or mucked seat) reaches the bet-read rows.
 */
import { describe, expect, it } from 'vitest';
import {
  applyGradeRecordHand,
  gradeRecordPacket,
  newGradeRecordBook,
  type GradeRecordHand,
} from './HorseGradeRecordFeed.js';
import {
  applyRecordHand,
  emptyRecordSections,
  recordHandIncrements,
} from '../engine/opponentRecord/OpponentRecordSections.js';
import { opponentRecordRead } from '../engine/opponentRecord/OpponentRecordRead.js';
import { OPPONENT_RECORD_CONSTANTS } from '../engine/opponentRecord/OpponentRecordConstants.js';
import { hudIdPrefix } from '../engine/opponentHud/OpponentHudProfile.js';

const A = 'a0000000-0000-4000-8000-000000000001';
const B = 'b0000000-0000-4000-8000-000000000002';
const node = { pot: 3, toCall: 0 };
function hand(
  i: number,
  showdown: GradeRecordHand['showdown'],
  reveal: GradeRecordHand['reveal']
): GradeRecordHand {
  return {
    id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    at: 1.7e12 + i * 30_000,
    variant: 'plo4',
    dealt: 2,
    mode: 'cash',
    speed: 'table',
    actions: [
      {
        userId: A,
        action: 'raise',
        amount: 7,
        stage: 'preflop',
        publicNode: { pot: 3, toCall: 1 },
      },
      {
        userId: B,
        action: 'call',
        amount: 5,
        stage: 'preflop',
        publicNode: { pot: 10, toCall: 5 },
      },
      { userId: B, action: 'check', amount: 0, stage: 'flop', publicNode: node },
      { userId: A, action: 'bet', amount: 10, stage: 'flop', publicNode: { pot: 14, toCall: 0 } },
      { userId: B, action: 'fold', amount: 0, stage: 'flop', publicNode: { pot: 24, toCall: 10 } },
    ],
    board: [
      { rank: 'A', suit: 'spades' },
      { rank: '7', suit: 'hearts' },
      { rank: '2', suit: 'clubs' },
    ] as never,
    showdown,
    reveal,
  };
}

describe('the grading record seam', () => {
  it('applies a hand exactly as the production writer functions do, and reads it as recordPacketFor does', () => {
    const book = newGradeRecordBook();
    for (let i = 0; i < 40; i++) applyGradeRecordHand(book, hand(i, [], {}));
    const want = emptyRecordSections();
    for (let i = 0; i < 40; i++) {
      const h = hand(i, [], {});
      const inc = recordHandIncrements(h.actions)!.get(A)!;
      applyRecordHand(
        want,
        { mode: 'cash', size: 'hu', speed: 'table' },
        h.at,
        hudIdPrefix(h.id),
        inc
      );
    }
    expect(book.get(A.toLowerCase())!.plo4!.ctx).toEqual(want.ctx);
    const ctx = { family: 'plo4', mode: 'cash', size: 'full', speed: 'lightning' } as const;
    const p = gradeRecordPacket(book, ctx, B, [A, B]);
    expect(Object.keys(p.opponents)).toEqual([A]);
    expect(p.opponents[A]).toEqual(
      opponentRecordRead({ plo4: book.get(A.toLowerCase())!.plo4 }, ctx, OPPONENT_RECORD_CONSTANTS)
    );
  });
  it('a hand ended by folds reveals nothing: its wagers enter the bet-read rows as public counts, none shown and none valued', () => {
    const book = newGradeRecordBook();
    applyGradeRecordHand(book, hand(1, [], {}));
    const rows = JSON.stringify(book.get(A.toLowerCase())!.plo4!.br ?? {});
    expect(rows).not.toMatch(/"(shown|value)":[1-9]/);
  });
});
