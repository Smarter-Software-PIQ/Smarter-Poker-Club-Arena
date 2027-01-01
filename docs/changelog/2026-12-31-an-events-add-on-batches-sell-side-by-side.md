# An event's add-on batches sell side by side

Migration `20261231203646_an_events_add_on_batches_sell_side_by_side.sql`.

## Why it was slow

The engine sends two add-on batches of an event at once, but the database served one purchase of an event at a time. Each
purchase took the event's purchase line alone, locked the event's row for writing, and rewrote four rows the whole event
shares: the event, its escrow, its club-day report and its manager wake. Every money row also held the event's row for
share, through the guards that keep a finished event's books closed, so two batches could never both reach their end.

## What changed

- A batch of Horse add-ons shares the line with the event's other batches, adds up what it owes the four shared rows, and
  writes each once, at its end, in one order.
- Inside a batch, and only there, four guards hold the event's row for key share instead of share. A batch commits only
  after it takes the row for writing itself and finds the event open and its pool not final. Otherwise all of it is undone.
- One table belongs to one batch at a time. The close of the period, a rebuy, a re-entry and a person's add-on still take
  the line alone.
- At its end a batch waits less than the deadlock check, so against a hand it is always the batch that gives way.

## Measured

On a copy of production's functions, two batches at once bought a 270-player field about 40 percent faster on two cores.
Wallets, stacks, ledger, escrow, promo custody, receipts, reports and the prize pool equal the one-at-a-time result.

## What keeps it this way

`scripts/ci/test-an-events-add-on-batches-sell-side-by-side-postgres.py` runs the real functions and fails if a batch waits
for another, if a shared row is written more than once a batch, if a batch outlives its event or its pool, or if a batch
makes a hand wait a second. It was checked against each of those regressions.

## Found by stress and fixed here

The check that no add-on mints chips read what was bought and what is on the felt in two steps. The event's lock used to
hide the gap; with four batches at once another batch committed inside it and a Horse who could pay was refused. Both are
now read in one statement. Sixteen runs of two to four batches after that: every Horse bought, no refusal, identical books,
in an ordinary event and in a mystery Free Buy whose add-ons fund the bounty pool.
