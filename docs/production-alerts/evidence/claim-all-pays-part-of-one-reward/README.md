# Claim All pays part of one reward (alert 371597)

Read on 2026-12-24 from Post-Deploy E2E run 51669300999 and production (read only).

- The Daily Missions journey failed at 22:28Z and again at 22:33Z on the release
  then being served. Both stopped at the same line: no `Reward Settled` dialog
  after Claim All. The server had answered, and the paid amount was over zero.
- Each run leaves one row in `smarter_private.diamond_challenge_parts`, the
  reward the cap paid in part:

| run       | part paid | Claim All |
| --------- | --------- | --------- |
| 22:32:38Z | 270       | no dialog |
| 22:29:37Z | 285       | no dialog |
| 21:25:36Z | 46        | dialog    |
| 20:30:40Z | 92        | dialog    |
| 19:42:41Z | 9         | dialog    |
| 18:48:38Z | 24        | dialog    |
| 17:54:39Z | 174       | dialog    |

- The cap is 300 a day. 285 and 270 are the whole day less a 15 or 30 diamond
  reward claimed just before, so one large reward took all the room and no
  reward was finished.
- `claim_daily_challenges_serialized_body` pays by `completed_at`, then `id`.
  The journey completes its missions together, so the order falls to random ids.
- All 33 rows in that table belong to deleted accounts. No claim on a
  remaining account has met the cap: every `daily_challenge_claim` from December 20 to 24 has an empty
  `limited_row_ids`.
