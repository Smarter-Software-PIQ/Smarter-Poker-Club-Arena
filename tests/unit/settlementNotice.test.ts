import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { settlementNotice } from '../../src/utils/settlementNotice';
import { sliceBlockAfter } from '../helpers/sourceWindow';

describe('what a player is told when a hand does not settle normally', () => {
  it('says a hand was voided only when the engine says so', () => {
    expect(
      settlementNotice({ reason: 'settlement_refused', hand_number: 7, voided: true }, 'Chips')
    ).toEqual({
      key: '7:void',
      message: 'This Hand Was Voided. Every Player Keeps The Chips They Started It With.',
    });
    for (const reason of ['settlement_refused', 'settlement_delayed']) {
      expect(settlementNotice({ reason, hand_number: 7 }, 'Diamonds')?.message).toBe(
        'Hand Settlement Is Being Verified. Your Diamonds Are Protected.'
      );
    }
  });

  it('a hand that was slow and then void is told both, once each', () => {
    const slow = settlementNotice({ reason: 'settlement_delayed', hand_number: 7 }, 'Chips');
    const refused = settlementNotice({ reason: 'settlement_refused', hand_number: 7 }, 'Chips');
    const gone = settlementNotice(
      { reason: 'settlement_refused', hand_number: 7, voided: true },
      'Chips'
    );
    expect(refused?.key).toBe(slow?.key);
    expect(gone?.key).not.toBe(slow?.key);
  });

  it('ignores anything else', () => {
    expect(settlementNotice({ reason: 'other', voided: true }, 'Chips')).toBeNull();
    expect(settlementNotice(null, 'Chips')).toBeNull();
  });

  it('is what the table shows', () => {
    const page = readFileSync('src/pages/TablePage.tsx', 'utf8');
    expect(sliceBlockAfter(page, "case 'SETTLEMENT_STATUS':")).toContain('settlementNotice(');
  });
});
