# A lobby Join opens the buy-in

Join Game in a club lobby holds a chair for sixty seconds, then opens the table. The lobby went to
`/table/<id>` without asking for the buy-in. It relied on the seat offer listener, which goes to the same
table with the offer. Two things broke that:

- The listener could run first, and the lobby's own navigation then replaced its request.
- A second Join while the chair was still held refreshed the same offer. The listener delivers an offer
  once, so nothing asked for the buy-in at all. On a table still open in a tab, `?buyin=1` had been spent.

The player then sat in front of a held chair until they tapped a seat themselves.

`cashSeatJoinArrival` now builds the lobby's destination. A held chair goes to `?buyin=1` with a mark for
that press, and the table opens the buy-in once for each press. A queue place and a player who is already
seated go to the table as before.

Alert: `WaitlistDeliverySlaDegraded`, row 465432. Tests: `tests/unit/mustMoveWaitlistEntry.test.ts` and
`tests/unit/waitlistAcceptedChair.test.ts`.
