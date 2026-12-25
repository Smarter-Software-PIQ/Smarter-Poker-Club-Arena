# A long history opens its statistics

On December 23 a member with 6,357 recorded hands could not open Player Stats. Six requests were cancelled at the
8 second limit between 14:06Z and 16:13Z, all in `ca_player_recorded_hand_coverage`. Nothing alerted.

For each hand the function needs a postflop pair and a start and end time. Both are saved in narrow tables, and 98% of
that member's hands have both, but it opened the wide `hand_history` record for every hand anyway.
`20261223172133` opens that record only when something saved is missing. Answers do not change.

Read-only on production, that member's 4,356 tournament hands: 3,642 ms before (storage partly cold), 102 ms after.
`scripts/dev/test-stats-saved-hand-evidence-postgres.sh` compares 74 sets of hands old against new, and fails on the
old reader because it opens hand records it does not need.
