# 2026-12-25: the merge window opens one auto-merge at a time

## What went wrong

At 4:15 AM CST the window opened and GitHub switched auto-merge off on #14380, #14397 and #14401: "Base branch was modified" (`parent_mismatch`). Nobody was told. #14397 merged six hours later.

Measured over the pull requests updated from 2026-12-11 to 2026-12-25 (1,337, of which 1,128 merged): 19 drops on 19 pull requests, in 9 windows. All 19 fell within 33 seconds of a window opening. People switched auto-merge off 12 times in the same period, which is a different event.

Of the 19, 10 merged within 5 minutes, 2 after 7 minutes, 6 after 3 to 9 hours, and #14024 was closed without merging.

## Why it could happen

For an armed pull request the "Migration merge window" status is the last thing GitHub waits for, so writing it green is what merges it. The keeper wrote the greens about 0.8 s apart; one merge takes GitHub 2 to 5 s. The merges overlapped, and GitHub does not retry one that finds main changed under it. Once (#14371) the merge that got in between was made by hand, on an unarmed pull request the same burst had opened.

## What changed

- The keeper waits for each armed pull request to merge before it opens the next. When another check still holds one, the wait ends after ten looks (about 15 s). Closing a window waits for nothing.
- Armed pull requests open before unarmed ones, so a hand merge does not land in the middle of them.
- The keeper of a single pull request, which runs beside the shared one, waits for a quiet moment first.
- If auto-merge still goes off while the keeper watches, its run says so.

## With the job that arms a dropped pull request again

#14431 landed the same day: a job beside the keeper arms again what GitHub dropped. It stays, for the collisions this change cannot prevent. Arming a green pull request merges it at once, so in the middle of a window it could have dropped the next one. It now waits for the same quiet moment, then reads and judges the pull request again before arming it. The keeper's own token still cannot arm anything.

At 1:10 PM CST that day, with #14431 live and this not, the window dropped two more (#14421 and #14428). Both were armed again 16 to 17 seconds later and merged. The net works; this removes what it was catching.

#14433 opens pull requests that replace one function in turns, with an empty minute between turns. The waiting here is kept inside a minute so that holds: closings are written before anything opens, a pass opens nothing more after 35 s, and a single keeper waits 30 s at most.

## What this does not cover

A hand merge, or an ordinary pull request whose checks finish, in the same second as a window merge can still collide. So can two single keepers when no shared keeper is running. The other job arms those again.
