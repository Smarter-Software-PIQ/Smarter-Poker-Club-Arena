# tests/knockout-evidence-is-read-before-the-locks.pg.law.test.ts

Guards the order of a mystery bounty finish: `fn_prepare_tournament_terminal_request` reads the knockout evidence while it holds nothing, and the settlement still proves that evidence itself under its own locks.
