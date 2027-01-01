# Recorded Client Test Times Are Read Again

**Seen.** Issue #15430: test files are dealt across machines by their recorded time, and ten took far longer than recorded, two of them client files nobody had timed. The machine that got one finished late and every pull request waited for it.

**Why it stayed.** The refresh of the client table could not finish: it asked for a hundred jobs of run 53179083298, which GitHub answers with 502, and stopped there. #15799 repaired that reader the same day, and this table is its first whole run.

**Now.** The client table holds the middle of three green runs, 1,220 files. No test changed.

**Not done, and why.** The engine table was measured too, and eight engine files still carry estimates from #15220 (50 to 72 seconds recorded, 141 to 263 measured). With the true times the tests a Horse switch waits for need 419 of their 600 seconds in the heavier of two parallel runs, over the half that `tests/unit/horseOptionSwitchSnapshotReaders.test.ts` allows. Three runs need 293. But a change to that step makes CI run it for real, and on a hosted machine it did not end in its 20 minutes. The measured table and the three runs are kept on the branch `claude/wip/switch-readers-in-three-runs`; they go in once that control has a machine it fits on. Issue #15430 stays open for them.

**What keeps it.** The existing check names a file that takes twice its recorded time. `tests/a-runs-jobs-are-read-one-way.law.test.ts` keeps the refresh able to finish.
