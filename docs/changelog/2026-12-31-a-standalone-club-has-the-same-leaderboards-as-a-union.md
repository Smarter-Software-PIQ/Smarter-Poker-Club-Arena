# A Standalone Club Has The Same Leaderboards As A Union

**What was wrong.** Tournament Points, New Players and Weekly Play, added December 30, showed only on the union's leaderboard. A player or owner in a club that belongs to no union was never offered them.

**Why.** The three database readers answered only for a union row, and the page mounted the boards only when a union was selected.

**Fix.** Both now also answer for a club that belongs to no union, from its own tournaments, members and hands. Weekly Play is for the club's owner and co-owners, the people who set its prizes. No prize is paid on these boards, and the union's answers are unchanged. A member club still reads them on its union's board, and the Diamond Arena has none.

**Cannot come back.** `scripts/ci/test-union-growth-boards.py` runs the readers on real PostgreSQL for a standalone club, a member club, the arena and the union; `leaderboardPageRecovery.test.tsx` and `UnionBoards.test.tsx` check what the page offers.
