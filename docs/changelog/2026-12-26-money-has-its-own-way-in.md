# Money Has Its Own Way In

Hand saves, tournament rebuys and add-ons, cash buy-ins, Horse cash rebuys and seat moves now go first over database
connections the engine keeps open for itself. The gateway, which used to be the only way, is the second one.

## Why It Was Slow

A cash buy-in took 965 ms on average and 89 ms at best; a rebuy took 923 ms. None of its lookups is slow. The time was
Postgres getting ready: the gateway closes connections that rest, and a new one has nothing planned. The same seven
one-row reads, in one session on production on December 26:

| | Planning | Pages read |
|---|---|---|
| First time | 16 ms | 4,697 |
| Second time | 1.2 ms | 28 |

A purchase runs hundreds of statements and comes along every ten seconds or so, so it nearly always paid that.

## Why It Was Fragile

There was one way in. A copy of a late hand save went through the same gateway that had lost the first.

## What Changed

- `smarter_private.fn_engine_money_lane` serves eight functions to the login Lightning already uses. It sets the request
  context the gateway sets, runs the same request hook and calls the same function. It refuses a purchase that does not
  name its receipt.
- `moneyLane.ts` hands the answer back in the gateway's own shape, so no caller knows which way a request went.
- The gateway is asked when the lane is not ready or full, when nobody knows what became of a request, and for every
  copy of a late one. Each request names its receipt, so the database answers a repeat from it.

## Also Fixed

A replaced tournament manager is refused with the same error code as a login with no rights. The lane that starts
tournament hands took one for the other and closed itself until the next engine: 6.5% of December 24 to 26. A refusal
by the game's rules no longer closes a lane.

## Turning It Off

Revoke EXECUTE on `smarter_private.fn_engine_money_lane` from `engine_lightning_lane`. Everything goes through the
gateway again, without a new engine.

## Proof

`scripts/ci/test-money-has-its-own-lane.py` (real Postgres: same arguments, types and context either way; 30 buy-ins
sent both ways at once charged 10 players once each; eleven refusals) and `moneyHasItsOwnWayIn.law.test.ts`.
