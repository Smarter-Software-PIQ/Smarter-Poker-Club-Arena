# A retired club is never one of your clubs

The World Hub games strip showed the owner "Lightning Internal Pilot / Open Your Club Lobby". The pilot was retired on 2026-10-31, but retirement leaves `clubs.status` as `active`, and `hub_my_games` read only that column. The pilot was his newest membership, so it was chosen.

`hub_my_games`, `fn_list_my_post_targets` and `fn_my_club_welcome_messages` now require `lifecycle_status = 'active'` and `retired_at IS NULL`. The pilot's rows are not deleted: its tables, rake and ledger entries are settled history.

Migration `20261223011531`. Pinned by `tests/a-retired-club-is-never-one-of-your-clubs.law.test.ts`.
