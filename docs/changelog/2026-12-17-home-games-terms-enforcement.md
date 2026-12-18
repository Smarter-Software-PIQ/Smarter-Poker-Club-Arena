# Home Games Enforce The Host Terms And Player Age

The functions that refuse a new group without the host terms and a join request
without the age confirmation were installed by 20261217183046, but nothing
called them. `20261217213709_home_game_terms_enforcement` attaches the two
triggers. It ships only after the World Hub screens that record acceptance
(the six-step host setup and the join screens, World Hub #4263) are serving in
production; installed earlier it would have refused every host and player
still on screens that did not ask.

Proven on PostgreSQL 17 by World Hub `__tests__/home-game-trust-postgres.test.mjs`.
Existing groups and members are untouched; host roster rows and service writes
are not requests. Nothing here moves a chip.
