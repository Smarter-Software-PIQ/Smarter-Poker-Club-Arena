# tests/an-integrity-flag-is-read-by-reviewers-only.law.test.ts

`public.anti_cheat_flags` has no policy for a player role. A flag is an unreviewed suspicion whose reason names the detector and the other player, so operators read it through the definer functions and the World Hub through the service role, and the player it is about never reads it. Runs 20261219025121 on a real PostgreSQL and fails any later migration that gives `authenticated`, `anon` or everyone a policy on the table.
