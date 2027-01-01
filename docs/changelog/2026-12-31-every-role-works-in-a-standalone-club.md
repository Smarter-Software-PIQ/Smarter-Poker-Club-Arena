# 2026-12-31 - Every Role Works In A Standalone Club

Co-owner, admin, super agent, agent, sub agent and player were compared, door by door, in a club of the Midway Union and in a club on its own. 949 database doors the app may call were run on a local copy of production's own functions, once for each role, a person who is not a member, and a member who was suspended. The money, role, game and member doors were run again with real amounts.

The roles agree. What differs is what a union keeps for its owner (opening games, schedules, the jackpot switches, Diamond Spins, minting), and there a standalone club's own staff have it.

Found and fixed:

- **A suspended co-owner or admin kept every power.** About fifty checks look at the role and not at whether the membership is in force. Staff are now changed to Player before they can be suspended or banned, as was already needed to remove or blacklist them. Fixed in `20270101042110_only_a_clubs_own_active_staff_runs_it.sql`.
- **Players and agents of a standalone club were offered "Create Tournament" and "New Table", then refused.** The links now ask the same question as the page behind them.
- **A standalone club's co-owner and admin had no Club Bank tab in Administration,** although they may mint there.
- **The Create Tournament window's title and Close were hidden behind the header on every screen,** and so were the edit, schedule and contract windows of Table Management. They were drawn inside a page that is layered under the header. They are now drawn over it.

Found here and fixed in `20270101041527` and `20270101041528`, by the same day's work on what one club can see of another: anybody signed in could rewrite any club's rules, force a bomb pot or change a table's bomb pot settings, and a suspended super agent could still blacklist and mute.

The favorite reminder test failed when it ran within twenty minutes of midnight in Chicago, because it read one day of a readout that then holds two. It adds the days up now.

New parts for the club certificate, not yet called by it:

- `standalone-club-roles-case.mjs` gives the test players a role through the owner's own door, proves what each may and may not do, and puts the roles back.
- `standalone-club-create-case.mjs` creates a club on the real Create A Club screen, and a cash game and a tournament on the real Table Management screens.

Tests: `onlyAClubsOwnStaffRunsIt.pg.test.ts` (PostgreSQL), `aGameLinkIsOfferedToWhoeverMayOpenOne.test.tsx`, `standaloneClubStaffAndScreens.test.ts`, `createTournamentModalLocalDates.test.tsx`, `tableManagementSectionsAreSeparatePages.test.tsx`.
