# An empty leaderboard holds still while it loads

**Seen.** Post-Deploy E2E 51897623575 (2026-12-25, 10:36 PM Chicago) failed the leaderboard at 375, 393 and 430px: layout shift 0.41, limit 0.15.

**Who sees it.** Anybody whose board opens on a club with no rankings yet, so every owner of a new club. The test account hit it because Club Create Certification had just left it a new, empty club.

**Why.** A loading board holds a full screen (#14208). A board that turned out to be empty then shrank to 180px, and the scope and view controls under it jumped 228px into view. The proof before merge only ever loaded boards with players on them.

**Fix.** On a phone an empty board holds 60% of the screen, with its message at the top. The controls stay where they were.

**Stays fixed.** `tests/e2e/css/leaderboardLoadingLayoutCases.ts` now loads an empty board as well as a full one and reads the browser's own layout-shift score at four widths. It measured 0.25 on the old page. The law test pins the rule.
