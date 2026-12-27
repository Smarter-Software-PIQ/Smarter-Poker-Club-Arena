# The engine release asks for its code twice

**Seen.** "Qualify exact engine" hung four times between 4:14 PM on December 25 and 4:19 AM
on December 26 (Central), for 24 to 28 minutes each, and a Backup `plan` job was cancelled at
its three-minute limit at 11:37 AM on December 26. All on the code download.

**Why.** The four release workflows had no limit on the download step and no limit in git.
The guard added elsewhere earlier that day covered only the workflows that decide a merge.

**Fix.** The same as there, with room for the full history a release fetches: the first try
has four minutes, then the next step asks again and has six. Git's own floor is set too. Jobs
whose limit could not hold both gained ten minutes. The job that only reports a cycle nobody
owned keeps its single try and four-minute limit, because it may not hold its run open.

The Backup Engine got its second try from #14623 the same afternoon (three minutes, then five);
this adds git's floor there.

**What did not change.** Which commit is built, every certificate, admission, drain, freeze,
proof, rollback, seal and thaw step. The laws that pin those jobs read each pair folded back
into the one step it was, so they still prove that nothing else moved.

Law: `tests/a-required-check-never-waits-on-a-silent-download.law.test.ts`.
