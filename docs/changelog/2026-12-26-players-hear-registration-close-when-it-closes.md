# Players hear that registration closed when it closes

**Seen.** On November 14 the tournament page learned to say "Late Registration Closed. Rebuys Are Still Open". The engine half of that change (#10837) was never merged, so no player has ever seen it. In an event whose rebuy levels run longer than its registration levels (the 25 Chip Bankroll Builder, Sunday 200 Deep Stack), players were told nothing at registration close and "Late registration closed" three levels late.

**Why.** The database answers `rebuy_window_open` at registration close and keeps the pool open. The engine read that answer as "still open" and announced only when the pool itself closed.

**Fix.** The engine announces registration close once, at its own level, with `rebuysOpen: true`, and announces the pool's close when rebuys end with `rebuysClosed: true`. The page then says "Rebuys Are Now Closed". No chips, prizes or windows change.

**Not carried over from #10837.** Its extra alert when a guarantee is short at registration close. The house covers those by design (December 25: 35K Nightly and Mystery Bounty both covered in full), so it would fire every night for nothing. `overlay_cover_short` still reports a guarantee that was not covered.

**Stays fixed.** `server/src/tournament/EntryClosePrizeContract.test.ts` asks the real method four times and pins exactly two announcements.
