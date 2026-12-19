# 2026-12-18: the double deal detector reads Lightning by instance

`fn_detect_double_dealing` reports two hands that overlap on one `table_id`.
Every hand of a Lightning game is recorded under one host table, so overlap
there is how the game works. From 4:07 PM CST on 2026-12-18 each run of the
World Hub spin-sweep named a Lightning host and answered 500; a real double deal
would have been hidden in the same line.

## Shipped (`20261219003146`)

- A Lightning hand is compared inside its `lightning_instance_id`.
- Classic tables: same window, same 1 second floor, the same row per pair.
- A classic hand overlapping a Lightning hand on one table is still reported.
- New: one player held by one Lightning game in two hands at once. A `fast` or
  `normal` fold releases the player at that moment
  (`fn_lightning_fast_fold`), so a folder dealt again is not reported; a player
  may sit in several games, so different games are not compared.
- Cost: the old body was planned without its argument and expected 924,629 hands
  where two hours hold about 10,000. It is now planned for its window, finds
  overlap in one ordered pass, and builds pairs only for a lane that pass names.
  The player check covers the newest 30 minutes (two sweeps), because
  `lightning_hand_player` is read by random id: 15 s cold over two hours, at most 1.2 s
  over 30 minutes.

## Evidence

- Production, read-only, nine hours to 6:37 PM CST: 26,820 hands, 3,548 of them
  Lightning, 2 tables that dealt both kinds. No lane overlap, no mixed overlap,
  and none of 19,558 Lightning seats with an earlier hand in the same game was
  dealt before release (closest: released 0.38 s before the next deal).
- `scripts/ci/test-double-deal-detector-postgres.py` (CI, server tests shard 2):
  red on the installed body, silent after, and every constructed double deal
  caught.

## Deliberately not changed

- The World Hub sweep. It already reads this function's rows as they are.
