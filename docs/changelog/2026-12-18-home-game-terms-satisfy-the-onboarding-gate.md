# New Accounts Can Join Home Games Again

Before: no account created since 2026-04-27 could join a Home Game, claim a
seat, RSVP or create a group. Every write through the player's own session
reached `fn_hg_require_onboarded_on_write`, which refused with
ONBOARDING_REQUIRED unless `profiles.home_games_onboarded_at` was set, and only
the retired welcome flow ever set it. 7,070 later accounts had it empty. The
join route reported the refusal as a server error.

Found by the first signed-in production check: the Home Games QA player had
confirmed its age through the join screen's own `hg_accept_terms` and was still
refused.

After: `20261218035500_home_game_terms_satisfy_the_onboarding_gate` lets a
current Home Game Host Terms or player age acceptance (`hg_terms_acceptance` at
`hg_terms_version`) satisfy the gate. Accounts onboarded before stay onboarded; an account with neither is
still refused, which the migration's own probe proves before COMMIT. The body
is pinned by md5 on both sides. Nothing here moves a chip.

The function serves 16 tables from one body and read `NEW.owner_id`,
`NEW.host_id` and so on directly, columns most of those tables do not have, so
plpgsql_check refused it (ten 42703 errors) and this file missed its first
install window. The same table-to-column map now reads the row through
`to_jsonb(NEW)`, which compiles for every table it is attached to.

Regression guard: World Hub `__tests__/home-game-onboarding-gate-postgres.test.mjs`
runs the file against production's own pre-image, and the Home Games live check
(`scripts/qualification/homeGamesLive.mjs`) joins, claims and withdraws as a
fresh-style account after every Home Games release.
