# The Backup asks for the code twice

**What happened.** On December 26 at 11:37 AM Central, Backup Engine run 51983736116 asked GitHub for the code and received
nothing. The planning job had a limit of three minutes in all, so it was cancelled, and candidate `a83d36ae0217` never got its
turn on the Backup host. It cost nothing that time: two other candidates were certified for the 1:00 PM cutover. When the
stalled candidate is the only one, it costs an engine cycle.

**Why.** #14584 gave every workflow that decides a merge a second try at the download. The Backup Engine does not decide a merge,
so it was not on that list and still asked once.

**Fix.** The planning, copy and certification jobs of `backup-engine.yml` each stop a download after three minutes and ask again.
The optional history read after a seal, which already falls back without the code, stops after three minutes. The planning job
now has room for all of it (14 minutes; it normally ends in under one). What is tested, and what it takes to pass, is unchanged.
The law that covers the merge checks covers these jobs too.

**Also.** The Lightning eviction suite in `tests/dr-posture.test.ts` starts a real PostgreSQL and had a flat 60-second limit, so
it failed a healthy push on a busy Mac. It now uses the same load-aware limit as the other tests.
