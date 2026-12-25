# An integrity flag is read by reviewers only (2026-12-18)

**Before:** any signed-in player could read the rows of `anti_cheat_flags` raised against them through the data API: an unreviewed suspicion, the detector that raised it, what it measured and the other player's id. The policy dates from April and was meant as transparency about moderation actions; a flag is not an action. 97 open flags were readable this way.

**After:** migration `20261219025121` drops the policy. Operators keep reading flags through `fn_club_anti_cheat_flags` and the integrity queue, and the World Hub with the service role. No screen read a player's own rows.

**Kept:** the table's SELECT grant, which returns no rows without a policy. `AntiCheatPage` shares one realtime channel between this table and `anti_cheat_events`, and removing the grant would refuse the whole channel.

**Hardening:** `tests/an-integrity-flag-is-read-by-reviewers-only.law.test.ts`.
