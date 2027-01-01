# The club pages are opened as an iPhone too, and a page that becomes slow is named

After every app update each club page was opened in Chromium only. An iPhone never
draws a page with Chromium.

**Two browsers at once.** The same pages now also open in WebKit with an iPhone
profile (size, density, touch), as the owner and as a player, in a job of their
own beside the Chromium one. A fault leaves a picture of the page in the run.

**One fault was WebKit's reporting, not a page's.** Opened one after another, a
local page that asks for nothing was called crashed with "Load failed": the page
before it still had a request open, and WebKit reports the dropped request only
while the next page is opening. Each page is now left before the next is judged.

**How long each page takes** is measured inside the page, by its own clock, to the
moment it says its last new thing. The times of the last 20 runs are kept in one
artifact, `club-page-times`. A page is called slow when it took twice its own
median and five seconds more in two runs in a row. None of 2,807 openings in the
19 runs measured was over both marks even once. Earlier times that cannot be read
make the run "could not tell": neither a pass nor a failure.

**A fault found on the way.** The check was meant to tell a person of the second
failure in a row. It looked for its own earlier result under a job name that did
not exist, so it never found one and sent every first failure.

Guards: `tests/unit/standaloneClubPages.test.ts`, `tests/unit/clubPageTimes.test.ts`.
