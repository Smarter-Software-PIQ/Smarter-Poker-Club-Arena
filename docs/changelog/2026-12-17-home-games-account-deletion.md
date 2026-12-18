# A Home Games Host Or Player Can Delete Their Account

No account that had ever hosted or joined a Home Game could be deleted: two
Home Games foreign keys RESTRICT the profile delete and four block auth.users.

Two files, the same split as 20261211012558 and 20261211012603:

- `20261217211527_home_game_account_deletion` installs at merge. It holds the
  three functions and changes no behaviour, because nothing calls them yet.
  Its probe runs both branches of `hg_account_leaves` against production's own
  columns before COMMIT.
- `20261217211736_home_game_account_deletion_attaches_in_the_daily_window`
  waits for the daily break. It gives the six foreign keys a delete action,
  lets a closed group have no owner, and attaches one BEFORE DELETE trigger and
  one AFTER UPDATE OF status trigger to the profile relation. Both take SHARE
  ROW EXCLUSIVE on a relation written in every instant of play.

Proven on PostgreSQL 17 by World Hub `__tests__/home-game-trust-postgres.test.mjs`,
which applies these exact bytes. Nothing here moves a chip.
