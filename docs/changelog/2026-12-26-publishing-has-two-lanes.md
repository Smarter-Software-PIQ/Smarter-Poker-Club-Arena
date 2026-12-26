# A burst of merges no longer starves its own publishing

**Seen.** 25 pull requests merged between 4:14 and 4:19 AM Chicago on 2026-12-26,
when the merge window opened. Publishing them took until 4:49. A publication by
itself takes about seven minutes.

**Why.** Every merge started its own, and up to ten tested at once on sixteen
machines each. The first passed its tests at 4:21 and then waited nine minutes
for one machine to publish on. The 2026-12-24 rule ends a waiting publication only
once a newer one has finished testing, so a burst still started all of them.

**Fix.** Merges publish in two lanes, taken in turn: one running and the newest
waiting in each. A publication reads the tip of main when it starts, so the one
that starts carries every merge whose run was ended while waiting. That was
already the publisher's design; nothing made use of it once preparation left the
production lock on 2026-10-29.

**What stays.** Two, not one, so a merge that lands during a publication still
starts at once. A running publication is never cancelled, the production lock is
unchanged, and an undo or gateway request never shares a lane.

**The trade.** If the newest commit on main fails its tests, the good ones waiting
with it are held until main is fixed. Before, one of the middle runs could have
shipped them.

`tests/publishing-has-two-lanes.law.test.ts` runs the workflow's own expression
through GitHub's rule: a burst of 25 needs four publications and every merge is
live within two turns; a merge every five minutes never waits.
