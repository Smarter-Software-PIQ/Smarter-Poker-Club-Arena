# No script makes a complete clone partial (2026-12-31)

**What was wrong.** #15502 stopped one script from fetching with `--filter=blob:none` in a complete clone, which makes that clone, and every worktree that shares it, download old file contents one by one. Four more scripts did the same: the engine release wait, the live page check, and the cashier and lobby screen proofs.

**The change.** The first two filter only where the clone is partial already, as a runner's is. The other two fetch main plainly. The engine release wait also asks whether main holds the release, not whether the commit is known: a partial clone downloads any commit it is asked about, so a newer release on main was read as not on main.

**What stops it.** `tests/no-script-cuts-a-complete-clone.law.test.ts` runs both on a complete and a partial clone, and refuses a new unguarded filter.

**Not changed.** The clone on the owner's Mac has been partial since at least November 10 (`remote.origin.promisor` is set and 59 partial packs are in it). That needs a repair of the clone, not of a script.
