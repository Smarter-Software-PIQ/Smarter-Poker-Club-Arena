import { describe, expect, it } from 'vitest';
import { addOnRefusalText } from './addOnRefusalText.js';

describe('a refused top-up says why', () => {
  it('passes on the promo stake reason, and nothing else from the database', () => {
    const own =
      'Insufficient Own Chips. Promo Chips Can Play Stakes Up To 0.50 Big Blind Until Their Fees Are Paid. You Have 12 Of Your Own Chips For This Table.';
    expect(addOnRefusalText(own)).toBe(own);
    expect(addOnRefusalText(`${own}\nCONTEXT: PL/pgSQL function x()`)).toBe(own);
    expect(addOnRefusalText('Insufficient balance for user 5d3a')).toBe(
      'Insufficient wallet balance'
    );
  });
});
