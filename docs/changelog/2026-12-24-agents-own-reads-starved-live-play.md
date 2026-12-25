# Agents' own reads starved live play (2026-12-24)

From 14:44 to 14:52 UTC several analysis sessions read `hand_history` at the same time. Each had raised its own time
limit to 170-300 seconds. Two statements alone read 5.3 and 7.1 GB, and the disk ran at 6,136 of its 6,000 provisioned
operations a second.

While that lasted, four Horses missed a tournament add-on, satellite `6a7852c3` dealt no hand for 189 seconds, and
scheduled database jobs failed to start.

**Now:** while the disk is starved, a direct read of `hand_history` or `ca_horse_decision_records` is cancelled after
20 seconds (migration `20261224151102`, checked every ten seconds). With a healthy disk nothing is cancelled.

**If your read was cancelled** (`canceling statement due to user request`): nothing was lost but the read. Ask for a
shorter `created_at` range, run one read at a time, and wait before trying again. Cancels are listed in
`smarter_private.bulk_read_cancels`.
