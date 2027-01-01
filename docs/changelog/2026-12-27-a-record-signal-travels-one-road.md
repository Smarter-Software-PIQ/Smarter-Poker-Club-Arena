# A record signal travels one road

**What was slow.** Every hand save tells open member pages that the players in it, and the agents above them, changed.
It said so twice: a NOTIFY that the engine and the record gateway deliver, and a stored Supabase Broadcast row kept
since October 19 until the first road was proven. Measured on production, December 27: a stored row costs 1.31 ms, a
NOTIFY 0.013 ms. Nine players in a hand mean 33 of each, about 31 ms of a save that averages 140 ms. From 8 to 10 PM on
December 26, when 4.6% of tournament hands started late, about 319,000 rows an hour were stored.

**Why it was still on.** The switch was left for later and nobody came back to it. The balance messages fixed on
December 26 (#14676) were a second set on top of these.

**Fix.** 20261227192352 turns the stored copy off. It refuses if the first road is not ready. Pages keep hearing every
change, and re-read once after a reconnect. A tab open since before late October no longer updates a member page by itself
until it is reloaded. The dispatch-only proof `private-record-client-proof.mjs` tested the stored copy as a fallback and
now refuses to start, by design.

**Proof.** `scripts/ci/test-a-record-signal-travels-one-road.py` plays the real dispatcher before and after.
Law: `tests/a-record-signal-travels-one-road.law.test.ts`.
