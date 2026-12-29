# The Near-The-Money Shove Option Can Be Switched

2026-12-26. PLO Strategy lane. `nashPushFoldIcm` was built on Nov 15 2026 for all-ins near the money and could only ever be off: the
option switch held it off-only under the owner preflop range hold, and nobody replayed it. The hold is lifted for this option by
name, in source and in the database whitelist (`20261227225832_horse_option_unlock_nash_push_fold_for_watch_only.sql`).

Nothing changes in play. The option stays off by default, no switch row is written, and switching it on still needs its evidence,
its authority file and the switch tool's checks. Its sibling `holdemTournamentAllInIsPricedOnOpponentPrizeEquity` stays held.

2026-12-27. The option had never named the hands it changes; it now records `pay_jump_push_fold_changed` per hand and proves its decision cost (`docs/horse-root-causes.d/an-option-that-could-never-be-switched-never-named-the-hands-it-changes.md`). Its first test (13,674 hands, Dec 4 to 21) met 9 of 10 bars: it is not switched on; the unlock is for watch-only.
