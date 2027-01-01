# A short guarantee is reported after the rescue has tried, not before

**Seen.** `HorseOverlayGuard.guarantee_tracking_short` raised three alerts on the evening of 2026-12-25. Every event covered its guarantee: Nightly 35K by 34,580 and 100 Chip Mystery Bounty by 11,800, with nothing paid by the house.

**Why.** The warning fired 30 minutes before entry closed. The Horse rescue, which asks for every missing entry, starts at 20. So the warning described a gap nothing had tried to fill yet.

**Measured.** 52 warnings in 45 days. In 47, the entries of the next 20 minutes alone covered the gap. `overlay_cover_short`, which reports a rescue that failed, never fired.

**Fix.** The warning now waits until 10 minutes are left, when the rescue has had 10 minutes to work. An event still short then is worth reading about.

**Unchanged.** The rescue itself, the `overlay_cover_short` alert, and the report when a guarantee closes with house money.

**Stays fixed.** `server/src/services/horseOverlayRescue.test.ts` fails if the warning ever comes less than ten minutes after the rescue starts.

Engine change: live after the next certified cutover that carries it.
