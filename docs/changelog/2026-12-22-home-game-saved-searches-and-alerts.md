# Saved Home Games Searches Live On The Account And Can Alert

Before: a player's saved Home Games search was kept in one browser's device
storage. Nothing on the server knew it existed, it did not follow the player to
another device, and the original ask ("notify me whenever a matching home game
has an opening") could not be met. The page only said "N New Or Updated
Matches" when the player came back and reopened it.

After, two files recorded here byte for byte from World Hub (branch
`wip/home-games-saved-search-alerts`), which holds the screens, the sweep and
the tests:

- `20261222011757_home_game_saved_searches_schema`: the new relation
  `public.hg_saved_searches` (at most eight per account, RLS on, a deny-all
  policy, no grant to any role, `user_id` to `auth.users` ON DELETE CASCADE) and
  a seventh staff switch, `saved_search_alerts`, on by default. A location is
  stored only when a player opts in to alerts on a radius search, as a point of
  two decimals in a column that cannot hold more, and a CHECK refuses it on a
  search whose alerts are off.
- `20261222012124_home_game_saved_search_alerts`: the player functions (list,
  save, one-time import, remove, mark seen, set alerts), the two service-role
  functions the existing minute push dispatcher calls (claim, finish), and one
  edit of `smarter_private.hg_filter_alert`.

The alert gate edit: a saved search alert is a `home_game_new` notification
with `alert_kind` `saved_search` and no `group_id`, because it goes to a player
who has not joined the group. The gate gains one branch for it, ahead of the
membership rules: the staff switch, the player's own opt-in, the New Home Games
preference and the six-a-day cap. The cap count moves into one function,
`smarter_private.hg_pushes_today`, used for group alerts and saved search
alerts alike. Pre-image `b2af59b5230054171f3d42932785611f` (read from production
on 2026-12-22; it is the body World Hub's `20261221123546` installed), post-image
`57fea8581885b2518853aba1db9ab5d0`, both asserted by the file.

Nothing here moves a chip or a diamond, adds a schedule, or touches a live
relation. Both files are ordinary installs.

Regression guard: World Hub `__tests__/home-game-saved-searches-postgres.test.mjs`
installs both files on PostgreSQL 17 over production's own alert gate and
proves the limit under racing saves, owner-only access, the claim under an
overlapping run, the coarse point's storage and deletion, the preference, the
cap in both directions, the staff switch and account deletion.
