# The seat doors ask the one question

Two database doors each kept a private copy of a question that another function already answers. Both copies were wrong.

**A rebuy was refused in an Early Bird event.** On December 31 three players were refused a rebuy, six tries in all:
jp88 in NEW YEARS EVE Bounty Hunter (5:15 PM Chicago), Trickdog85 (6:53 PM) and robertwarren15 (7:17 and 7:18 PM) in
QUICKSHOP NEW YEARS TURBO, both Alaska Aces. Nobody was charged, because the chair and the purchase are one
transaction, but each of them was out. `fn_ca_assign_tournament_player_seat_locked` added up the chips bought in by
itself and left out the Early Bird bonus. On December 30 the bonus had been taught to
`fn_ca_tournament_chip_supply` only. The door now reads that function and has no sum of its own.

**A busted player's chair could not be given up.** On January 1 htownshane lost his last 6.12 at a KINGS CLUB cash
table, and his chair was refused eight times from 12:23 to 12:26 PM. Four small promos he had already paid the fees
for were still open, waiting for the promo sweep at 12:34. The hand commit counted them as free;
`fn_moved_seat_leaves_no_locked_promo_position` counted them as locked. It now asks `fn_ca_promo_locked_at`, as the
hand commit does. No chips were owed.

**The third copy.** `fn_ca_resume_original_paid_tournament_entry` also added up the chips for itself and refused when its sum
differed from the one supply, so it could never work in an Early Bird event. Nobody has met it: it has run once, in
September. It now reads the one supply too (its own migration), and the law refuses a new copy in any function.

No migration here writes a stack, wallet, ledger or promo row.

Guards: `tests/unit/theSeatDoorsAskTheOneQuestion.pg.test.ts` (real PostgreSQL, production's bodies, both refusals
reproduced before the fix) and `tests/a-seat-door-never-keeps-its-own-copy-of-a-rule.law.test.ts` (every later
migration).
