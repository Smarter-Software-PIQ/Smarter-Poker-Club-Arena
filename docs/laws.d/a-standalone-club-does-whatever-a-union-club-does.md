# tests/a-standalone-club-does-whatever-a-union-club-does.law.test.ts

Owner, December 31, 2026: a standalone club is "TRULY A 1:1 CLONE OF WHAT THE CLUBS CAN DO INSIDE THE MIDWAY UNION." Three gaps were live that day (a recurring tournament only the Union page could switch off, a 2/5 cash ceiling for every club but Midway, a 0.50/1 Lightning game for Midway alone), and each was a rule that named Midway or a tool built only on a union screen.

`scripts/ci/standalone-parity.mjs` runs on every pull request. It refuses a new condition in `src` or `server/src` that asks whether a club is in a union or names a Midway club, a service call, database call or route only union screens use, and a new migration rule that names a Midway club or turns somebody away for having no union.

It also reads the settings files (`.json`) and plain JavaScript that ship, the edge functions, a file that sends a Midway club's id somewhere without comparing it, and tables, API routes and shared parts that only union screens use, whether or not they call a service. A migration is judged by when it was merged: `scripts/ci/standalone-parity.merged` is the closed list of those here by December 31, 2026, so one numbered in October and merged later is still judged. Never add to that list.

The answer is nearly always to make the rule the same for both. If it cannot be, write it down where it is found: `docs/standalone-parity.d/<path>.json` for code (add a word when two names would differ only in upper and lower case), or one header line in a migration, `-- @standalone-clubs: <why, and what a standalone club gets>`. Moving code, removing such a rule, choosing whose bank to read, and repairing Midway's own rows are silent.
