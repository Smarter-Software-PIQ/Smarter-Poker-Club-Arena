/**
 * LAW: WHEN THE PROMO TERMS CHANGE, THE MAIN SITE CHANGES WITH THEM (2026-12-27).
 *
 * WHY THIS IS HERE: smarter.poker's signup page, help assistant and Diamond Store state the promo
 * rules too, and they live in another repository, so nothing here failed when they fell behind.
 * It happened on December 26 (10x, and 25 deposited ending the rules) and again on December 27
 * (0.25/0.50 stakes, 50 chip events and a 30 day expiry, hours after all three had ended).
 */
import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { PROMO_PLAY_THROUGH_TERMS } from '../src/components/legal/promoPlayThroughTerms';

/** The Terms that World Hub src/lib/promo/promoChipRules.mjs was last checked against. */
const CHECKED_AGAINST = '00a0f3077fd4e242';

it('the main site was checked against the promo Terms players accept today', () => {
  const now = createHash('sha256').update(PROMO_PLAY_THROUGH_TERMS).digest('hex').slice(0, 16);
  expect(
    now,
    `The promo Terms changed. Update PROMO_CHIP_RULES in the World Hub repository ` +
      `(src/lib/promo/promoChipRules.mjs: signup, help and the Diamond Store read it), ` +
      `then set CHECKED_AGAINST to '${now}'.`
  ).toBe(CHECKED_AGAINST);
});
