# The Admin Dashboard, a co-owner without rights, and one club's cash outs

Third pass, December 25 2026. What was wrong, why, and what stops it coming back.

1. **A co-owner stored as `approved` had no rights.** `is_club_admin`, its twin and two membership helpers compared `club_members.status` with `active` alone. The first repair missed them because its search only knew one spelling of that comparison. `20261226021043` repairs these four, and the law now finds bare, aliased and COALESCE forms.
2. **The cash out box named one club and counted several.** `hub_my_games` picked the club of one request and added up every club's. `20261226021530` counts per club, and the count, link and screen all come from the same club.
3. **Leaving the club of your newest tournament hid the one you still play in.** The query took a single newest entry, then dropped it when that club was no longer yours. It now takes the newest per club you belong to.
4. **The Admin Dashboard said no tables were running.** Five screens asked for tables marked `active`; the engine writes `waiting` and `running`. The words now live once, in `src/services/clubHealth.ts`.
5. **"This Week" showed lifetime rake.** The card added up a lifetime column. It now reads the figures the Club Dashboard shows, and the printed weights come from the ones used in the score.
6. **Launching a template always failed.** The launch function reads tables marked as templates, and nothing marks one. A saved template now opens in its builder, loaded.
7. **Settlement history showed a Volume that does not exist.** That column was never created. It is gone, and a failed read says so.
8. **The agent cash out queue opened on an error.** Before its first read finished it had nothing to show and said it failed. It now says it is checking.

Several older tests checked these pages against invented rows (`status: 'active'`, a summed `total_rake`) and so passed with the faults in place. They now use the words and sources production has, and `tests/the-admin-dashboard-renders.test.tsx` renders the real page.

**January 1, 2027.** Refreshed on today's main. Production now holds 498 members stored as `approved`. The daily reward functions still ask for `active` alone; they pay Diamonds, so they are left to a change of their own.
