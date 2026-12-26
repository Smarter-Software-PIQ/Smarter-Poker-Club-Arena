# One law landing on main no longer uses up everybody's GitHub requests

**Seen.** At 2:48 AM Chicago on 2026-12-26 "Laws on current main" began failing
with `answered 403`. 22 runs died, and every pull request they were for stayed on
"Checking" or "renews itself", so none of them could merge until the hour ended.

**Why.** All job tokens of this repository share 15,000 REST requests an hour. A
law landing starts one run for each pull request ready to land, about twenty. To
find what could land beside its own, each run then read the checks of every other
active one, about 100 requests (36 pull requests, 99 requests, measured the same
morning). Six merges brought laws between 2:12 and 2:48 AM: 112 runs, about
11,000 requests, and the rest of the repository's workflows spent what was left.
Every workflow that reads GitHub then failed until the hour ended at 3:12. The
cost had grown with the square of the open pull requests since companions were
added on 2026-12-24.

**Fix.** The checks of all of them are read in one GraphQL query (measured: 50
pull requests, one point of a separate allowance), a second query only for the
ones past 100 checks. A run asks three REST requests before it starts however
many are open. A run this workflow started itself no longer posts "Checking" a
second time. Which pull requests are run, and what makes one ready, is unchanged.

**If it happens anyway.** The error now says the hourly limit is used up and when
it ends, instead of a bare 403 that reads as a missing permission, and each job's
last line gives the requests it used and what is left.

`tests/one-law-does-not-spend-the-hours-requests.law.test.ts` counts the requests
with 2, 20 and 45 pull requests open and refuses a per-commit read of the checks.

**Seen live.** The first run on the new code used 3 requests before it started.
(The first version of this note put the hourly limit at 1,000. Its last line
reported the real one.)
