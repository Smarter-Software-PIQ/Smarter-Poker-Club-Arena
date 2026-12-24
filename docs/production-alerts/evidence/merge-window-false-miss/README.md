# merge-window-false-miss (alert 463656)

`MigrationMergeWindowNotOpened` said nobody opened the merge window of 2026-12-24 13:10Z to 13:27Z. The window was open.

- The clock's run 51590795268 started at 13:04:01Z and held the window until 13:27Z.
- #14230 and #14232 carry migrations. "Install window open" was written on them at 13:10:00Z and 13:10:02Z, and they merged
  at 13:10:19Z and 13:10:32Z.

**Why the watch said otherwise.** It reads only pull requests that are still open. The two that proved the window were
merged by then. Of those left, #13969, #14068, #14028 and #14027 had been held inside the window for their own faults:
conflicts with main and a function body main had changed. None could turn green, so the watch answered "missed".

**Proof.** `tests/a-migration-merges-only-inside-its-install-window.law.test.ts` carries those status histories. The
verdict on them was `missed` before this change. It is `held` with the merged pull request, and `not-needed` without it.
A window with a pull request nobody touched is still `missed`.

Run against the real statuses of #13969, #14068, #14028 and #14230, read from GitHub on 2026-12-24 at about 15:55Z: the old
code answers `missed` for the three open ones, the new code `not-needed`, and `held` once #14230 is included.

The live query for merged pull requests uses GitHub GraphQL, which the session that wrote this could not reach. It was
checked with fixtures only.
