# Every live check names its causes

**Seen.** Post-Deploy E2E 53123178513 said `AggregateError: Published club-news proof or isolated cleanup failed.` and nothing else. What really failed was not in the log, so its cause could only be guessed (alert 371597).

**Cause.** An `AggregateError` prints its title and keeps its causes to itself. `withCauses()` has put them in the title since September, but the rule that requires it named two files. Eight errors in six other files still printed only their title.

**Fix.** All eight use it. The rule now reads every file under `tests/e2e`.
