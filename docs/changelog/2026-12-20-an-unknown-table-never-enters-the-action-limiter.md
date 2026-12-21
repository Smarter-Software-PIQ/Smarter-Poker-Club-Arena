# An unknown table never enters the action limiter (2026-12-20)

Found by an audit of the engine's own request limits.

## What could happen

`POST /action` spaces one player's actions at one table 250 ms apart
(`server/src/http/rateLimit.ts`). The window's key is `userId:tableId`, and
`tableId` is text the caller writes in the request body (up to the 16 KB body
cap). The handler asked the limiter before it looked the table up, so a
request naming a table that does not exist still left a key behind for sixty
seconds. Past 1,000 keys the limiter walks its whole map on every allowed
action. One signed-in account sending made-up table ids could grow that map
without bound and make every player's action, on every table, pay for the walk
on the engine's single core. No player report: this was read from the code,
not from an incident.

## Cause

`server/src/handlers/action.ts` called `checkRateLimit(userId, tableId)` above
`getTableEngine(tableId)`.

## How it got in

The limiter was first keyed by the user alone, which is bounded by the number
of accounts. The 2026-08-19 fix for multi-table play added the table to the key
(correctly) and left the call where it was, above the table lookup, so the key
space became whatever a caller chose to type.

## Fix

The table is found first. A table this engine does not hold is answered 404
and never becomes a key; a real table is spaced exactly as before. The replay
lookup still sits above both, so a re-sent action is still never told to slow
down. No timing changed.

## Pinned by

`server/src/handlers/anUnknownTableNeverEntersTheActionLimiter.law.test.ts`
(real handler, real limiter). On the old handler: 2,000 made-up table ids left
2,000 keys, and the second request for an unknown table was answered 429.

## Delivery

Engine code: it reaches production only at a certified cutover.
