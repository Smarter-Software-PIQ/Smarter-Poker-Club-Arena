# An add-on does not wait for another player's promo fees (2026-12-25)

On December 24 the Nightly 35K add-on break closed with 113 of 621 Horses unserved. An event's add-ons are bought one
at a time, at 146 ms each, and two parts of that time were not purchases:

- **Promo fees.** About 75 ms of a purchase went into adding up the buyer's promo fees while the whole field waited.
  The engine now has them added up from the start of the last hands, outside the purchase lane, for people and Horses
  alike (`fn_ca_ready_tournament_addon_fees`, migration `20261225055423`). No chips move and no add-on is sold early.
- **The gap between batches.** About 20 of 88 seconds passed while one batch's answer travelled back and the next was
  sent. A second batch now always waits at the lane.

Prices, eligibility, receipts and the length of the break are unchanged. `#14380` and `#14394` shorten the purchase
itself.

Proof: `scripts/ci/test-add-on-fees-are-ready-before-the-break-postgres.py` (the totals are readied while another
session holds the event's lane and row) and `TheAddOnBreakServesTheWholeField.test.ts` (621 purchases of 100 ms with a
400 ms round trip take under 63 s; one batch at a time takes 83 s).
