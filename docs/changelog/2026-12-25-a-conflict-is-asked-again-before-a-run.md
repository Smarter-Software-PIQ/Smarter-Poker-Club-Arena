# A conflict is asked about again before a run

**Seen.** #14458 answers a conflict from GitHub's own word, without a run, because #14334 had been run 33 times and conflicted every time. On the first push to main after it merged (ada2cf5af80f, 3:35 PM Chicago, 2026-12-25) #14334 was run once more.

**Why.** A push to main makes GitHub work out again whether each pull request conflicts. Until it has, its list answers `UNKNOWN`. That push read 245 pull requests at once and was told of 2 new conflicts; the next pass, seconds later, was told of 36 more. The rule treats `UNKNOWN` as "not a conflict" and runs the pull request. The tests gave the answer at once, so they never met the case.

**Fix.** In `scripts/ci/laws-on-current-main.mjs`, a pull request that is about to be run and was listed as `UNKNOWN` is asked about by itself, at most four times, three seconds apart. A conflict is then refused without a run. With no answer after that it is run, as before, so none can be left waiting. Only a pull request that would be run is asked about, so the cost is a few reads per push.

**Stays fixed.** `tests/a-push-to-main-rechecks-only-what-can-merge-soon.law.test.ts` now lists #14334 as `UNKNOWN` first, and pins the number of looks and who is asked about. Two of its tests fail on the script as it was.
