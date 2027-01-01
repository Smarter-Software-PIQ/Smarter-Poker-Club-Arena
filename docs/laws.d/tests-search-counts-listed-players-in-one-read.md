# tests/search-counts-listed-players-in-one-read.pg.law.test.ts

`fn_community_search` counts listed players through `smarter_private.fn_ca_listed_player_ids()`, one read, and never asks the listing rule once per profile (alert 465970). On real PostgreSQL the list and `smarter_private.fn_ca_listed_player(uuid)` agree on every kind of account, for a person, a certification account and nobody, and a later migration that changes the rule changes the list with it.
