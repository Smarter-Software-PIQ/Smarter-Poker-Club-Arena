# 2026-12-10: The Remaining Club Arena Security Findings

Lane CA-E, branch `security/ca-e-remaining-lows-2026-12-10`. Continuation of the
2026-12-08/10 security review (`2026-12-08-database-access-rules.md`,
`2026-12-08-anonymous-tables-sessions-and-channels.md`,
`2026-12-08-anonymous-table-public-channel-gaps.md`,
`2026-12-08-engine-anonymous-seats-staff-status-and-open-subscriptions.md`,
`2026-12-10-remaining-database-access-rules.md`,
`2026-12-10-atomic-functions-for-promo-desk-payout-and-funding.md`,
`2026-12-10-static-origin-sends-its-security-headers.md`). Every item below was
read again from current `main` and from production's catalog on 2026-12-10
(pg_class grants, pg_policies, pg_views, pg_proc bodies and grants; no user
rows). Nothing was applied by hand: each migration reaches production only by
merging to protected main.

## The List

Re-run of the advisor-style checks, then every item the earlier lanes left.

| #   | Finding                                                                                                                                                                                                                                                                                                                    | Severity | Status                                                                                                                                                                                                                                                                             |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `spin_bonus_pools` (every Spin owner's live reserve: balance, seed, deposits, draws, seed wallet, activator) readable by the public API key: policy "Anon read access" `USING (true)` for PUBLIC, SELECT granted to anon and authenticated. Club Arena's own source calls it a money table with no client-readable policy. | Medium   | Fixed, `20261210154224` + `20261210154229`                                                                                                                                                                                                                                         |
| 2   | `union_announcements` (union and club staff messages and authors) `USING (true)` for PUBLIC, anon included; no browser reader since 2026-07-21                                                                                                                                                                             | Low      | Fixed, `20261210154224`                                                                                                                                                                                                                                                            |
| 3   | `daily_spins` (each account's rewards) `USING (true)` for anon and authenticated; no reader                                                                                                                                                                                                                                | Low      | Fixed, `20261210154224`                                                                                                                                                                                                                                                            |
| 4   | `table_activity` (who cashed out how much at which table) `USING (true)` for authenticated; no reader                                                                                                                                                                                                                      | Low      | Fixed, `20261210154224`                                                                                                                                                                                                                                                            |
| 5   | `flash_pool_players` (who sat in which fast-fold pool with what buy-in) `USING (true)` for authenticated; no reader                                                                                                                                                                                                        | Low      | Fixed, `20261210154224`                                                                                                                                                                                                                                                            |
| 6   | `fn_check_anti_farming_gift_cap(sender, recipient, amount)`: SECURITY DEFINER, executable by authenticated, no caller check; answers another account's 24-hour diamond sending totals, farming flag and broadcaster bans                                                                                                   | Low      | Fixed, `20261210154224`                                                                                                                                                                                                                                                            |
| 7   | `fn_player_rakeback_rate(account, club, volume)`: same shape; answers another player's private rakeback deal                                                                                                                                                                                                               | Low      | Fixed, `20261210154224`                                                                                                                                                                                                                                                            |
| 8   | `get_unique_players_24h(club)`: same shape; any club's 24-hour player count from its chip ledger (its two siblings on the same World Hub page were already service-role only)                                                                                                                                              | Low      | Fixed, `20261210154224`                                                                                                                                                                                                                                                            |
| 9   | Tables in exposed schemas with row security off                                                                                                                                                                                                                                                                            | -        | None found (`public`, `storage`, `graphql_public`; `smarter_private` grants nothing to browser roles)                                                                                                                                                                              |
| 10  | Owner-rights views readable by a browser role                                                                                                                                                                                                                                                                              | -        | Three, all decided earlier: `ca_closed_player_labels` (closed by queued window file `20261210053038`), `tournament_players_public` and `hand_history_for_viewer` (filter by the caller in their own WHERE)                                                                         |
| 11  | `hand_history.has_human` and `horse_exploit_recorded` / `horse_exploit_dealt_count` "may say whether horses were in a hand" (left 2026-12-08, not checked)                                                                                                                                                                 | -        | Checked, not an exposure: the viewer reads only hands they were dealt into, so `has_human` is always true for them; `horse_exploit_recorded` is set from `game_variant` alone (`fn_horse_exploit_mark_hand`) and `horse_exploit_dealt_count` is the dealt-in count every seat sees |
| 12  | `fn_union_club_performance(union, weeks)`: definer, no explicit check, reads `union_pnl_settlements` for the union named                                                                                                                                                                                                   | -        | Checked, refused today: it always calls `fn_union_reconciliation_report`, which raises 42501 for a signed-in non-overseer, so the whole call fails. Left as is (no behaviour change needed)                                                                                        |
| 13  | Eleven non-definer functions/procedures in `public` with a mutable `search_path` (linter WARN)                                                                                                                                                                                                                             | -        | Not exploitable: none is SECURITY DEFINER, and neither anon nor authenticated can CREATE in `public`. Not changed                                                                                                                                                                  |
| 14  | F5.8, public Realtime topics `table:<id>`, `table-observers-<id>`, `mystery-chest-<id>`, `t-break-<id>`, `typing:<conversation>`                                                                                                                                                                                           | Medium   | Left, see below                                                                                                                                                                                                                                                                    |
| 15  | F5.10, INSERT into six allowlisted public buckets at any object name                                                                                                                                                                                                                                                       | Low      | Left, see below                                                                                                                                                                                                                                                                    |
| 16  | F2.6, a copied token keeps working on the database API after sign-out until it expires                                                                                                                                                                                                                                     | Low      | Left, see below                                                                                                                                                                                                                                                                    |
| 17  | World Hub `pages/api/club-arena/table-chat.js` does not refuse an anonymous table                                                                                                                                                                                                                                          | Low      | Left: other repository (World Hub lane)                                                                                                                                                                                                                                            |

Items the earlier lanes closed and that this lane did not touch (installed
today): `fn_nit_check`, the five `fn_mystery_bounty_*` readers, the fifteen
helper predicates, `tournament_schedule_spawns`, club art, `commander_checkins`,
the table-topic policies, and the promo, desk, payout, funding and MFA work.

## Cause

The same shape as on 2026-12-08: a grant plus a `USING (true)` policy, or a
SECURITY DEFINER function executable by `authenticated`, decided access from
"is a database role" or from the id the caller typed, where the row belongs to
one club, one union or one person.

## Fix

| Migration                                                       | Install                                                                         | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `20261210154224_money_and_private_rows_leave_the_browser_roles` | ordinary (grants, one new SQL function, one view, four policies on cold tables) | `fn_spin_tier_availability()` (SECURITY DEFINER, `search_path` pinned) answers the lobby's one boolean per club as the owner, to a caller with an account only (`auth.uid()` present: the signed-in lobby's badge); `v_spin_tier_availability` keeps its two columns and `security_invoker` and selects from it. Browser roles lose every privilege on `spin_bonus_pools`, `union_announcements`, `daily_spins`, `table_activity` and `flash_pool_players`; the four cold open policies are dropped; the three functions keep EXECUTE for `service_role` only. Pinned pre-images: the view (md5 `de10d909a6ba3402ffbd7628b1d48b30`) and `fn_spin_reserve_owner` (md5 `6c28a9dbb936d147b30ca543c573d5eb`, unchanged). Post-image: `fn_spin_tier_availability` md5 `14e66ca76ab442d0cd0fe08dd8817150`. |
| `20261210154229_spin_pool_open_read_policy_is_dropped`          | `daily-maintenance` window, `@locks: public.spin_bonus_pools`                   | Drops "Anon read access" on `spin_bonus_pools`. DROP POLICY takes ACCESS EXCLUSIVE, and every Spin buy-in and settlement writes the table. Refuses to run until `20261210154224` has withdrawn the browser grants; until then the policy admits nobody.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

Grants named for every function created or changed:
`fn_spin_tier_availability()` REVOKE ALL FROM PUBLIC, anon, authenticated;
GRANT EXECUTE TO authenticated, service_role (the view is `security_invoker`, so
the signed-in caller needs EXECUTE). `fn_check_anti_farming_gift_cap`,
`fn_player_rakeback_rate`, `get_unique_players_24h`: REVOKE ALL FROM PUBLIC,
anon, authenticated; GRANT EXECUTE TO service_role.

### Merge Order

1. `20261210154224` installs when the branch merges (after the 04:15 end of the
   nightly schema freeze and outside minute :50 to :03 UTC). It depends only on
   installed objects.
2. `20261210154229` queues for the next 04:00 window and refuses itself if 1 has
   not installed.

No client or engine change: nothing in this branch is engine code.

## Callers Traced

- `spin_bonus_pools`: no browser read (`useSpinsWallet` goes through
  `/api/club-arena/spin-activation` and the checked `fn_spin_owner_state`;
  `spinSpec.ts`, `ChipStatement.tsx`, `DynamicWallet.tsx` only name it in
  comments or labels). Engine `TournamentRecurringService` and World Hub
  `pages/api/club-arena/union-wallet.js` read it with the service role. All
  other readers are definer functions. The one dependent with caller rights was
  `v_spin_tier_availability`, read by `src/hooks/useSpinTierAvailability.ts`
  for `LobbyTable`'s 100x badge: now answered by the owner function.
- `union_announcements`: World Hub `pages/api/horses/floor-admin.js`
  (operator route, service role). `UnionDashboardPage` posts to
  `club_announcements` instead since 2026-07-21.
- `daily_spins`, `table_activity`, `flash_pool_players`: no reader in Club
  Arena, the engine, the World Hub or Commander; `join_flash_pool` is a definer
  function. None is in the Realtime publication.
- `fn_check_anti_farming_gift_cap`: `send_stream_gift`,
  `send_wallet_diamond_transfer` (definer) and the trigger function
  `fn_enforce_anti_farming_caps` on `diamond_transactions`, which no browser
  role can write (service role and definer owners only, so the invoker trigger
  runs as one of those). World Hub `pages/api/live/gift.js` only mirrors it.
- `fn_player_rakeback_rate`: `fn_member_rakeback_terms`,
  `fn_club_set_member_role`, `ca_club_members_page`, `fn_ca_hierarchy_payables`,
  `fn_close_settlement_period` (all definer) and the trigger function
  `fn_club_members_staff_earn_no_rakeback` on `club_members`, which no browser
  role can write.
- `get_unique_players_24h`: World Hub `pages/api/club-arena/club-analytics.js`
  with the service role.

## What A User Or Room Will Notice

Nothing. The lobby's 100x badge reads the same boolean for a signed-in player. A
signed-out visitor already could not read `v_spin_tier_availability` (anon never
held EXECUTE on `fn_spin_reserve_owner`, so the invoker view refused it with
42501); the view's anon grant is withdrawn to match.

## Verified

- `bash tests/sql/browser-roles-2026-12-10/run.sh` on PostgreSQL 16: production's
  definitions, policies and grants for the objects involved, then 17 cases
  before and after both migrations as the browser roles PostgREST uses. All 17
  pass after the first install and after a second install; all 10 restricted
  cases fail before. The window file refuses to install before the ordinary
  file. `verify.sql` reads 5 of 5 true. The pre-image md5s computed there equal
  production's.
- `tests/money-and-private-rows-of-2026-12-10-stay-off-the-browser.law.test.ts`
  (6 cases) with its `docs/laws.d` entry.
- `a-patched-function-declares-its-post-image`,
  `a-migration-proves-its-functions-before-commit`,
  `a-revoke-from-anon-must-name-public`, `law-registry`,
  `migrationVersionUniqueness`, `a-window-migration-waits-for-the-daily-break`,
  `every-anon-definer-in-bootstrap-and-migrations-is-accounted-for`,
  `anon-executes-only-what-it-needs`, `theTwoAnonDefinerListsAgree`,
  `a-migration-never-holds-the-live-tables-hostage`, the two spin-pool laws, and
  `the-access-rules-of-2026-12-10-stay-closed`; `check-definer-authorization`
  and `check-migration-preimage-collisions`.

## Not Verified

- No statement ran on production or a schema copy. The required rehearsal is the
  first execution there; `tests/sql/browser-roles-2026-12-10/verify.sql` is the
  readback.
- The post-image md5 was computed on PostgreSQL 16; production runs 17.6.
  `pg_get_functiondef` prints a LANGUAGE sql function identically on both, but
  the `@live-proof` readback is the confirmation.

## Left, With The Reason

- **F5.8, public Realtime topics (Medium).** The database half is installed
  (`20261210053032`). Closing the topics needs, in order: the engine sending on
  both the public and the private topic for one release (`timeBankBroadcast`,
  `HorseTableGestures.broadcastChat`, `TournamentManagerBase.broadcast`,
  `TournamentManagerEliminations` mystery chest), which ships only through a
  certified cutover; then a client release opening `TableWebSocket`,
  `RealTimeResultPanel`, the chest and the break listeners as private. Browsers
  also send on `table:<id>` and `mystery-chest-<id>` (reactions, throws, shown
  cards, presence, chest picks), so during the client rollout a browser on the
  old bundle and one on the new bundle stop seeing each other's reactions until
  the old one reloads. That is a cross-release plan with a visible transition,
  not a contained fix for this lane; it is unchanged from the plan in
  `2026-12-10-remaining-database-access-rules.md`. `typing:<conversation>` needs
  a participant policy with the messenger client change.
- **F5.10, bucket INSERT (Low).** A signed-in account can create, but not
  replace, an object at any name in `avatars`, `live-recordings`,
  `social-media`, `stories`, `uploads` and `user-media`. Narrowing it to the
  caller's folder needs every World Hub upload path's name shape traced first;
  a wrong narrowing breaks uploads. World Hub lane.
- **F2.6, session liveness on the database API (Low).** Asking
  `fn_ca_player_session_live` for every authenticated request adds one
  primary-key lookup per request on the hottest path; it needs a measured
  rollout, not a blind change.
- **World Hub `table-chat.js`** should refuse an anonymous table explicitly;
  its send path currently fails before the insert. Other repository.
- **Broad reads left by product design** and not changed: `bbj_winners`
  (public jackpot hit board), `player_position_stats` (signed-in position
  stats), `user_lucky_wheel_spins` (profile activity feed, 0 rows),
  `tournament_schedules` (lobby schedule), `promotion_leaderboards`, and the
  World Hub social tables. Changing who sees a leaderboard or a schedule is a
  product rule, not a defect this lane can infer.
