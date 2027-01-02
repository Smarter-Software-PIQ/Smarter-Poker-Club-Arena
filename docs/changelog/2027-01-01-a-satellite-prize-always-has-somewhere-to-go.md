# A satellite prize always has somewhere to go

Owner, 2027-01-01 15:57 Chicago: build and harden the satellite list. Three causes, three fixes.

## Horses kept winning seats they could not use

**What broke.** In the eight days to January 1, 498 satellite wins were paid as a spare ticket. 477 went to a Horse
that already had a way into the event: 375 held a seat or ticket when they entered, 102 gained one while playing two
satellites into the same event. 149 Horses held 210 unused Sunday 200 tickets.

**Why.** The Horse entry door had rules for when and how often a Horse buys, and none for whether winning was worth
anything to it.

**Fix.** `20270101215945`: a Horse does not enter a satellite while it holds a seat in the event, an unused ticket of
its price, or a place in another unfinished satellite into it. It is the Horse's own choice at its own door. A person
may enter as many as they like.

## A price change left tickets with no event

**What broke.** The 100 chip Mystery Bounty became 25 chips and 91 tickets had nowhere to go. Three 75 chip tickets
had been stuck since an earlier event was switched off, and nobody knew.

**Why.** Nothing connected a schedule's price to the tickets sold against it.

**Fix.** `20270101215946`: a price change, a switch off or a delete is refused at commit while it would strand a ticket.
The change can pay those tickets in chips in the same transaction. The payment door now follows that rule instead of one
event's name. Tickets already stranded are paid when it installs.

## The cheap way in was hidden in a tab

**What broke.** 215 entrants on December 31, no person among them, with twelve satellites a day into the event.

**Why.** Satellites were listed only on their own tab.

**Fix.** The event's first screen says "Win A Seat For 5 Chips" with the next start and opens that tab. It shows only
before the start, to a player who is not in yet, when a satellite can still be entered.

## Held by

`tests/a-satellite-prize-always-has-somewhere-to-go.law.test.ts`,
`tests/unit/aHorseWithAWayInLeavesTheSatellite.pg.test.ts` (real PostgreSQL), `tests/unit/satelliteWayIn.test.tsx`, and
the real funded satellites in `scripts/ci/test-satellite-value-awards.py`.
