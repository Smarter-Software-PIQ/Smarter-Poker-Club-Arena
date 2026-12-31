# 466779, 466780: a new player dealt in behind the button

`ca_stats_witness_audit()` counted one button disagreement in the window
2026-12-31 22:36:30Z to 22:46:30Z (audit log row 10292). The hand is
`d52d77f6-87e3-4198-8b3b-048e0b154749`, cash table `717fe2fa`.

| hand     | seats dealt     | button | small | big | entry post |
| -------- | --------------- | ------ | ----- | --- | ---------- |
| c8620558 | 1 2 4 5 6 7 8 9 | 2      | 4     | 5   |            |
| d52d77f6 | 1 2 3 4 6 7 8 9 | 2      | 4     | 6   | seat 3     |

Seat 3 was new. With seat 5 still at the table the next blinds were button 4,
small 5, big 6, so seat 3 could post and enter. Seat 5 left before the deal.
The big blind still went to 6, seat 4 posted the small blind again and the
button stayed on 2, which put seat 3 between the button and the small blind.

The other three windows that disagreed since the cash big blind anchor of
December 26 have the same shape (one entry post, in the seat between):

| hand                    | button | entry post | small | big |
| ----------------------- | ------ | ---------- | ----- | --- |
| 40814a5b (12-29 02:15Z) | 6      | 7          | 9     | 4   |
| 9b95dd35 (12-30 00:11Z) | 6      | 8          | 9     | 2   |
| eec33f14 (12-30 14:07Z) | 8      | 9          | 2     | 3   |

The previous hand was read for d52d77f6 only. The witness is right in all four
and is not changed.

What was not established: which of the two gaps seat 5 left through. The entry
gate counts a player who is already leaving, and `dealHand` drops a leaver
again under the seat lock. The fix covers both.

Test: `server/src/engine/aCashBigBlindIsPaidOncePerOrbit.law.test.ts`, 3 of its
15 cases fail on `origin/main` engine code and all pass here. 163 engine test
files that touch this code were run locally.
