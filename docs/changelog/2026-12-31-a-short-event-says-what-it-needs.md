# A Short Event Says What It Needs

## What Was Wrong

On December 30 a standalone club's tournament sat one player short for hours past its start. The start countdown read 0:00 and nothing else, so nobody was told what it was waiting for or what would happen to their buy-in.

## What Changed

From ten minutes before the scheduled start, a scheduled tournament that is short of its field says so under the countdown on its Detail tab: "Needs 1 More Player To Start". When the automatic refund rule applies, it adds the time: "Everyone Is Refunded In Full At 3:45 PM If It Does Not Fill", in the player's own time. When that rule does not apply, or cannot be known, nothing is said about a refund. When the read fails, nothing is said at all. It is information only.

Both answers come from one read, `fn_ca_short_event_notice` (migration 20261231041637), which uses the launch's field size and the refund rule's own conditions. It answers only a player who may already read that event's roster. If the refund rule in `server/src/tournament/emptyPastStartEvent.ts` changes, change this read with it.

There is no new timer. The screen's existing refresh asks again, at most every 30 seconds while the number of entrants is unchanged.

## Proof

`tests/unit/aShortEventSaysWhatItNeeds.pg.test.ts` (real PostgreSQL) and `tests/unit/aShortEventSaysWhatItNeeds.test.tsx` (the screen).
