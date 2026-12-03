# An Anonymous Table Leaks Nothing, Live Or Afterwards

Date: 2026-12-03

## What Was Still Leaking

At a table created as anonymous (`tables.is_anonymous`) every other player
must appear as `Player <seat>` with no avatar, to everyone, during play and
afterwards. User ids stay, because money and statistics key on them. Two
changes on 2026-12-02 scrubbed the live seat map, the stored hand and the
client hand review
(`2026-12-02-anonymous-table-hands-stay-anonymous.md`,
`2026-12-02-anonymous-table-hands-are-stored-anonymous.md`). Three groups of
leaks were left, all closed here. There are no anonymous tables in
production, so nobody was exposed and nothing needs settling.

## 1. Live Engine Events

Four events every viewer of the table receives carried the real username:

- `seat_taken` (`ServerTableEngineDealing.emitSeatTaken`, moved out of the
  dealing loop into its own method so it can be tested);
- `insurance_offers`, for the leader and for every opponent
  (`ServerTableEngineRunout.broadcastInsuranceOffers`);
- the insurance decisions `insurance_accepted`, `insurance_declined`,
  `insurance_settled` and `insurance_cashed_out` (the InsuranceEngine
  forwarder in the `ServerTableEngineBase` constructor);
- `all_in_equity` (`ServerTableEngineRunout.emitAllInEquityPayload`, and the
  worker equity list beside it).

Each now passes the name through one helper, `eventDisplayName(seat, name)` in
`ServerTableEngineBase`. At an anonymous table it returns the seat name from
`anonymousSeatName`, the same name the felt shows and the stored hand keeps.
At an ordinary table it returns the name exactly as before, so those payloads
are unchanged. No avatar is added and the user id is kept.

Every other table event was read and carries no name: showdown, hand
complete, run it twice, rabbit hunt, seven deuce, bomb pot, time bank, seat
moves and seat left, the jackpot hit events (the cross-table announcement
was already fixed on 2026-12-02), Lightning (its state goes through its own
`seatIdentity`, its jackpot and time bank frames carry no names) and horse
table talk (which never names a player by rule). Tournament manager events
(eliminations, knockouts) name players, but a tournament table is never
anonymous. The hand state snapshot stores usernames for crash recovery; it is
an engine-private table and is not sent to viewers.

## 2. Database Reads And The Jackpot Payouts

Migration `20261203061556_anonymous_table_jackpot_and_nemesis_reads_name_the_seat.sql`,
functions only, one transaction:

- Three helpers. `fn_ca_anonymous_seat_name` is the seat name from a stored
  roster (the engine's format, "Player" when unknown). `fn_ca_hand_is_anonymous`
  is true when the stored roster carries the engine's stamp or the table is
  anonymous. `fn_ca_anonymous_table_seat_name` is the name a payout stores,
  or NULL at an ordinary table; it never raises.
- `fn_bbj_recent_hits`, `fn_bbj_hand_detail` and
  `fn_poker_diamond_jackpot_hand_detail`: for an anonymous hand every name is
  the seat name, every avatar and player number is NULL, and the
  hand-unavailable branch names nobody. Both detail reads also return
  `anonymousTable`.
- `ca_player_nemesis` and `ca_player_nemesis_by_club`: hands dealt at an
  anonymous table are left out of the flows and the hands-together count,
  because a running total per opponent id identifies the opponent whatever
  label it carries. This test uses the table's flag. A per-hand stamp check
  would mean one `hand_history` lookup per hand on the statistics path, and
  `hand_history` has no index on `players`. So a hand from a table later
  switched back to ordinary counts again. That is the one gap left, and the
  fixture test records it.
- `bbj_atomic_payout_v2` and `fn_bbj_mini_payout` wrote real names into
  `bbj_winners`, which members can read and subscribe to. These move money,
  so their full bodies are not sent again, because a stale copy could undo
  live work. Each is rewritten from its live text by one anchored replacement:
  the two display-name values in the `bbj_winners` insert become
  `COALESCE(fn_ca_anonymous_table_seat_name(...), <the name it wrote>)`. The
  migration refuses unless the needle occurs exactly once, and unless undoing
  the replacement gives back the live definition byte for byte. Amounts, keys,
  idempotency, locks, ledger writes and recipient credits do not change. The
  helper returns NULL on any error, so a display name can never stop a jackpot
  paying.

## 3. Client

The drilldown and the winners list show what the RPC returns. Two things
there still read the user id:

- `BBJHandDetail` now marks the replay model anonymous when the RPC says so.
  That keeps the viewer's note markers, which are keyed by user id, off the
  seats.
- `BBJRecentHits` seeded the generated monogram with the user id. Its colour
  would have given that player the same mark on every hit and at every
  ordinary table. An anonymous hit (seat name, no avatar) is seeded with the
  payout instead.

The Nemesis panel links to opponents' profiles, but anonymous-table hands no
longer reach it. The live jackpot feed (`bbjHitFeed`) uses the stored name
and the enriched winners list, and both are now seat names.

## Horses

Every seat is treated the same. Nothing added here reads whether a player is
a horse.

## Tests

- `server/src/engine/anonymousTableEventsNameTheSeat.law.test.ts`: each
  changed event at an anonymous table (seat name, no avatar, same user id)
  and at an ordinary one (unchanged).
- `tests/anonymous-table-jackpot-and-nemesis-reads-name-the-seat.law.test.ts`:
  each replaced read is the newest definition, keeps its signature and carries
  the anonymous branch. Each payout replacement changes exactly one line of
  the previous body: the display names.
- `tests/components/anonymous-table-jackpot-surfaces.test.tsx`: note markers
  off and only seat names in the drilldown; the monogram seed of an
  anonymous hit is never the user id.
- The migration was installed on a fixture schema in PostgreSQL 16 over the
  previous payout definitions. Its probes ran, and the reads, helpers and
  Nemesis exclusion were checked against anonymous, ordinary, stamped-only
  and pruned hands.
