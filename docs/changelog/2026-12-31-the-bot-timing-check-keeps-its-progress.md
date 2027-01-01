# The bot-timing check keeps its progress (2026-12-31)

**What was wrong.** The hourly check for players who act with machine-like timing was cancelled at its 10 second limit
eight times between December 25 and December 30. Nobody was judged in those runs.

**Why.** Since December 23 it totals each finished hour of hands once. A run could open two unread hours plus the hour
being played, however long that took, and a cancelled run kept nothing. The busiest hours hold about 10,000 hands.
On December 30 one of them was never finished and it failed five runs.

**What changed.** It works in ten-minute slices and opens no new one after five seconds. Whatever it finished is kept,
and the next run carries on from there. The rules for who is flagged are the same, for people and Horses alike.

Migration `20261231091053`. Law: `tests/bot-timing-reads-each-hand-once.law.test.ts`.
Evidence: `docs/production-alerts/evidence/bot-timing-detector-times-out/`.
