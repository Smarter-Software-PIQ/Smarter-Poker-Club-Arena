# A Red Pull Request Holds No Merge Turn (2026-12-25)

**What happened.** "Satellite Into Sunday 200 Deep Stack" (`4522f699`) never started on December 25. Its fix, #14513,
was green on every required check and armed at 10:17 PM Chicago, and the 10:10 to 10:27 PM window closed without it.

**Why.** Pull requests that replace one function are opened one at a time, and one with a written outage override goes
first in every turn (#14433). #14495 replaces the same function, carries an override, and had three failed required
checks, so it could not merge. It was the only one opened for the whole window. The turn rule promised that one that
cannot merge gives way after four minutes; an override made that untrue.

**The fix.** `readRedHolds` in `scripts/ci/migration-merge-window.mjs` reads the required checks of pull requests that
share a function. One whose newest required run failed is held, override or not, and takes no turn. It is read again
every pass and rejoins once green. A check that is running or could not be read changes nothing. This only ever holds a
pull request GitHub would refuse to merge anyway; it opens nothing new.

**What stops it returning.** `tests/two-pull-requests-that-replace-one-function-merge-in-turns.law.test.ts` replays the
two pull requests through the real `publish`.
