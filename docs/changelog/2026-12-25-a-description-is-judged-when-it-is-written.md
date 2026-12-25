# A description is judged when it is written

Law: `tests/a-description-is-judged-when-it-is-written.law.test.ts`.

**Measured.** 21 of the last 74 failed CI runs failed first in the compile job. The ones that failed 60 to 90 seconds in
were `sensitive-paths-reviewed`: the pull request touched a registered path and its description had no "Security review:"
section. Each cost the rest of that run (20 to 39 minutes, up to 418 machine minutes) and a second one.

## Why It Broke And How

The rule arrived on December 11 as the third step of the longest repository job, next to two code guards. A description is
not code: its author can only fix it on GitHub, after the push. Nothing looked at it when it was written, the step that
did ended the whole job, and `ci.yml` does not run on `edited`, so a corrected description changed nothing by itself.

## The Fix

- The Ownership map check, which already runs on `opened` and `edited` and takes seconds, applies the same script to the
  description.
- The required step in `typecheck_compile` is unchanged and still required. It is now the last step, so it re-reads the
  live description after the code checks, about six minutes in. A section added in that time needs no second run.

## Hardening

The law runs the early step as written, against a stand-in file list: a missing section is refused, a filled one passes,
an empty file list is not a pass. It pins the required step's command, its place and that nothing made it advisory.

## Also: Browser Jobs Do Not Write The Evidence Archives

`docs/evidence`, `server/release-evidence` and `art-source` are 41,825 of the tree's files and 470 MB. Every job wrote them
to disk at checkout. The five browser jobs (17 machines on a client change) now leave them out. Only these five: the law
proves that nothing they run names one of the folders, and that no other job leaves anything out, because the unit,
engine, accounting and repository checks do read them.
