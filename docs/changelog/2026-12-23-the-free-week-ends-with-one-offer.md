# The free week ends with one offer, shown when it is due

Migration `20261223151240`. Built on `20261223065216` (the one entitlement answer).

The free month before this converted nobody of 996: it ended and nothing said so. The database now
decides when a player is shown the VIP card at the end of the free week, and writes each showing down.

- Days 5, 6 and 7 of the week, by the player's own clock, at most one a Chicago date.
- The first visit after it ended.
- One reminder during day 14. Nothing after that. A player not seen that day is not chased.

Not due: the free week is off, the player has VIP or a running pass, a card payment is open or
unsettled, they are in a seat or a Lightning pool, or they were a VIP after the week ended. None of
these uses a showing up.

`fn_vip_week_offer_show` is the one writer. It records and answers in the same statement, so two tabs
or two devices show it once between them. Both functions are for the World Hub's server only; no
player can run them or read `vip_week_offers`. Nothing is sent to anybody.

Proof: `tests/unit/vipWeekOffer.pg.test.ts`.
