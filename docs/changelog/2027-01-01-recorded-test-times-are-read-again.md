# Recorded Test Times Are Read Again

**Seen.** Issue #15430: ten test files took two to four times their recorded time, so the machine that got one finished late and every pull request waited for it. The cold call tests were recorded at 50 to 72 seconds and take 141 to 263.

**Why it stayed.** Their times were written by hand as estimates when the files were added (#15712). The refresh that replaces estimates could not finish on the client side: it asked for a hundred jobs of run 53179083298, which GitHub answers with 502, and stopped there. #15799 repaired that reader the same day, and this table is its first whole run.

**Now.** Both tables hold the middle of three green runs: 1,026 engine files and 1,220 client files. No test changed.

**What keeps it.** The existing check opens #15430 again when a file takes twice its recorded time. `tests/a-runs-jobs-are-read-one-way.law.test.ts` keeps the refresh able to finish.
