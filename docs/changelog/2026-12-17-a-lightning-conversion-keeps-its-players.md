# A Lightning conversion keeps its players (2026-12-17)

Dan (KingFish), twice in twenty minutes: "I WAS JUST INSTA KICKED OFF THE
TABLE", "LIGHTNING JUST STARTED AND I DID NOT GET MOVED TO THE NEXT TABLE",
"HOW ARE LIGHTNING GAMES STARTING WITH ONLY 5 PLAYERS AT THE TABLE ANYWAYS?!"

## What actually happened (production, read-only)

- 20:59 Chicago, NLH 0.50/1.00 Lightning Games: the Must Move game converted
  to Lightning with 7 players. KingFish was sitting out. His seat (208.75) went
  into the pool: `lightning_pool_session` active, 0 hands. No cash-out, no
  `left_at`, no sit-out eviction; the 5-minute sit-out clock never fired.
- 21:21, PLO4 0.50/1.00 Lightning Games: the same, 241.15, 0 hands.
- His table showed the Lightning view of other players' hands, an inert EMPTY
  chair and Join Lightning. No "Your Seat Is Ready", no move. It read as a kick.

## Three defects, three causes

1. **The tab never looked for the player's new chair.** The conversion read in
   `useLightningAnchorHandoff` ran only while the device believed its seat was
   funded. #13338 (2026-12-13) made the seat-exit latch clear that belief, and
   the Lightning view replaces the physical roster, so the hero drops out of it
   at the very moment of conversion. Every converted person before 12-12
   played hands; every one since had 0.
2. **The open chair was a dead plate.** `canSit` excluded every table of a
   Lightning game, so the Lightning view drew EMPTY with no click target.
3. **The game switched at five.** The specification
   (`fn_cash_cluster_lightning_thresholds_probe`) is 6-max ON 18 / OFF 12, but
   #7858 (2026-10-23) read "five ready players form a hand" as "five players
   switch the game" and `fn_cash_game_create_impl_20260905` stamped 5 / 4 into
   every new game, overriding the specification in twelve games.

## Fixes (no patches)

1. While an anchor is halted for Lightning the table asks the server
   (`fn_lightning_my_session`, auth.uid scoped) and accepts only an ACTIVE pool
   session anchored at this table, then follows the player's own chair into
   the room, the way a must-move follows a moved seat. Client memory no longer
   decides. #13647.
2. On the Lightning view an open chair is a +; the tap (and Join Lightning)
   goes to the player's own room, else the Join Lightning door. Nobody picks a
   chair. #13647.
3. The creator no longer stamps a threshold, the stamp is cleared, and the CHECK
   `cash_games_lightning_switches_on_above_one_table` refuses any non-always_on
   game whose ON threshold is at or below one table. Migration 20261218102917
   (first merged as 20261218041000, which #13649 also used; reissued so it
   installs).

## Hardening (why they cannot come back)

- `tests/lightning/lightning-converted-seat-follows-to-room.test.tsx`: the tab
  follows an active server session even when the device lost track of its
  seat; never follows another table's session or a session that is not active.
  Fails on the pre-fix code.
- `tests/lightning/funded-anchor-handoff.test.tsx`: departed seats are judged by
  server truth (no open session, no move), not by the client latch that caused
  this.
- `tests/a-lightning-player-between-hands-shows-their-balance.law.test.ts`: the
  - exists on the Lightning view and still routes only through Join Lightning.
- `tests/lightning/lightning-switches-on-for-a-crowd.law.test.ts`: no later
  migration may stamp a threshold of six or less or drop the constraint; the
  database itself refuses such a row.
