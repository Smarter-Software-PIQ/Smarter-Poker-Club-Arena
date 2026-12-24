# A folded Lightning hand settles after a later win (2026-12-24)

Five Lightning hands between 01:34 and 03:21 UTC on December 24 were played to
the end and never settled. Two people with locked promo chips were in them. Each
had folded, been dealt a new hand, won it, and seen it settle first. Their locked
chips rose with the win, and the older hand was then refused against its own
older stack (`original_winnings_sources_exceed_accepted_stack`). After ten
minutes a refused hand is voided: every bet goes back and the winner is not paid.

Migration `20261224032509` carries the results of later, already settled hands
into both ends of the older hand, for promo chips and for chips held for review.
Moving only the starting stack would have let the hand settle and then counted
the later win as lost. For chips held for review it also counts what is still in
an earlier running hand, as the promo check has since November 24.

The hands already voided are not settled by this change.

Proof on production's own function bodies:
`scripts/ci/test-a-folded-lightning-hand-settles-after-a-later-win-postgres.py`.
Pinned by `tests/a-folded-lightning-hand-settles-after-a-later-win.law.test.ts`.
