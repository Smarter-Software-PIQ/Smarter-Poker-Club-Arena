# tests/search-counts-listed-players-in-one-read.law.test.ts

`fn_community_search` counts listed players through `smarter_private.fn_ca_listed_player_ids()`, one read, and never asks `fn_ca_listed_player(uuid)` once per profile (8.1 s on every search, alert 465970, 2026-12-30). The two functions state the listing rule word for word the same, so a migration that changes who is listed changes both. The database proof runs on every pull request that touches a listing or search migration.
