# Pull requests that land together are tested together

Main was red from 4:15 to 7:10 AM Chicago on December 24, and at least 12 pull requests failed their own CI on tests they had not touched. Law: `tests/a-laws-verdict-renews-itself.law.test.ts`.

## What broke main

Two pairs, each green alone. Every commit between was checked out and the tests run on it.

| Merged               | Onto                                         | What failed on the merge                                                          |
| -------------------- | -------------------------------------------- | --------------------------------------------------------------------------------- |
| #14212, 10:15:48 UTC | #14199 and #14220, 33 and 45 seconds earlier | `money-tripwire-excludes-horse-funding`, `a-terms-change-never-locks-players-out` |
| #14226, 10:27:51 UTC | #14228, 12 minutes earlier                   | `aRefusedPreparedHandIsReleased`, `aRefusedHandIsReleasedByTheRealSave`           |

`Laws pass on the merge with current main` exists for exactly this. It had said **pending** on both heads ("Main ee62c3a7f92f has new laws") when they merged, because the ruleset does not require it. 40 of the last 100 merges went in while it was pending.

It could not simply be required. Twelve migrations merged inside one 17-minute install window that day, and each merge that brings a law makes every other verdict stale. One at a time, at three to six minutes a renewal, most of them would have missed the window.

## What changed

- **A run tests the pull request together with the others that are ready to land** (up to 12), after merging them all onto main. A verdict that passes names them in the status link, and a commit on main that is exactly one of them, at the head that was tested, no longer makes it stale. They can then land seconds apart.
- **A group that fails refuses nobody.** The pull request is judged alone and names no companion, so the first of the pair to land makes the other stale, its new run fails and names the law.
- **Only `decide` chooses companions, from the default branch's script.** The job that runs pull request code can only confirm what it was offered.
- **A push to main is answered in seconds.** Comparing 403 open pull requests one at a time took 200 seconds, and the next push waited for it. Eight are compared at a time.

## Proof on the real commits

The script was run on the heads and mains above, with the laws it selected itself:

- #14226 on the main it merged into: refused, both refused-hand laws named.
- #14212 on the main it merged into: refused, both laws named.
- #14226 beside #14228, and #14212 beside #14199 and #14220, before any of them merged: the group fails, no companion is named.

## Not covered

Two pull requests that break each other and merge within the few seconds before the first merge reaches the other's status. Only a merge queue closes that, and a queue would run the whole CI again for every merge.
