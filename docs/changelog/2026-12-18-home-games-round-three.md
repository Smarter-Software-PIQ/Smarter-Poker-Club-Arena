# Home Games Round Three: Safety, Trust And Hand-Over

Before strangers join games at people's homes:

- `20261218041000_home_game_round3_schema`: tables `hg_address_views`,
  `hg_game_feedback`, `hg_safety_alerts`, `hg_age_flags` (RLS on, no browser
  grant); feature switches `new_groups` and `joins`; trust kinds `safety`,
  `feedback`, `age_flag`.
- `20261218041100_home_game_round3`: new-group and join pauses; a public or
  listed group needs an owner with a verified phone; the arrival details
  record who read them; host and player ratings; game-day safety reports that
  page staff (source `home-games-safety`, critical); underage flags that hold
  joins until staff review; hand-over to a co-host, and a departing owner's
  group passing to its longest-standing co-host; player data and host roster
  exports; the sweep removes old address views and the release check's
  cancelled games; the operations figures leave the release check's group
  out; probe mailboxes never receive alert or rakeback email.

Twelve installed bodies are edited in place, each pinned by md5 on both sides.
Proven on PostgreSQL 17 by World Hub `__tests__/home-game-round3-postgres.test.mjs`
over production's own table definitions and pre-images. Nothing here moves a chip.
