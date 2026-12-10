# 2026-12-10: The Remaining Database Access Rules

Continuation of the 2026-12-08 security review
(`2026-12-08-database-access-rules.md`, `2026-12-08-anonymous-tables-sessions-and-channels.md`,
`2026-12-08-anonymous-table-public-channel-gaps.md`). Each item those changelogs
listed as left was read again from production's catalog on 2026-12-09
(policies, functions, grants, bucket settings, the security linter; no user
rows) and either closed here or decided below with the reason. Branch
`security/ca-db-remaining-access-rules-2026-12-10`. Nothing was applied by
hand: every migration reaches production only by merging to protected main.

## Cause

The same shape as on 2026-12-08: a grant, a policy or a definer function
decided access from "is signed in", or from the id the caller typed, where the
data belongs to one club, one room, one tournament or one person.

## Fix

| Migration                                                                     | Install                                                                                                                                                         | What It Closes                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `20261210053025_server_only_helper_predicates_leave_the_browser_roles`        | ordinary (GRANT and REVOKE only: no PostgREST reload, no table lock)                                                                                            | F5.11 and F4.11: fifteen SECURITY DEFINER helper predicates that answered about any account id (club role, agent links, friendships, the cash re-entry floor, purchases, the certification-identity check that reads `auth.users`) lose EXECUTE for PUBLIC, anon and authenticated. `tournament_schedule_spawns` (an engine register) loses SELECT for anon and authenticated. anon loses its unused SELECT on `commander_checkins`. |
| `20261210053032_club_art_checkins_and_table_topics_ask_who_is_calling`        | ordinary (three functions; policies on `storage.objects`, `commander_checkins`, `realtime.messages`)                                                            | The first write of a club card or banner needs authority over the club its name points at, and an object planted earlier can no longer be overwritten by the account that planted it. `commander_checkins` is read by that room's active staff. F5.8, database half: three `realtime.messages` policies say who may join `table:<id>`, `table-observers-<id>`, `mystery-chest-<id>` and `t-break-<id>` as private channels.          |
| `20261210053038_tournament_children_and_closed_labels_follow_their_tournamen` | `daily-maintenance` window, `@locks: public.tournament_players, public.tournament_bounties, public.tournament_deal_votes, public.tournament_final_table_events` | `tournament_bounties`, `tournament_deal_votes` and `tournament_final_table_events` are read by the people a row names or by a caller who may read the tournament. `ca_closed_player_labels` is no longer selectable by a browser role: the two restrictive policies on `tournament_players` ask `fn_ca_player_account_is_closed(account)` instead.                                                                                   |

Engine: `HorseTableTalk.tableRefusal` refuses an anonymous table first. A
`table_chat` row carries its author's account id; the horse chat writer is the
service role, which the policy of #13018 does not bind.

### Merge Order

1. `20261210053025` and `20261210053032` install when the branch merges (after
   the 04:15 end of the nightly schema freeze, and outside minute :50 to :03 UTC).
   Neither depends on the other, on #13018, or on a client release.
2. `20261210053038` queues for the next 04:00 window. It depends only on
   `20261208170417` (installed). It does not touch `table_chat` and does not
   conflict with #13018's window file.
3. The engine rule ships with the next certified cutover. No migration depends
   on it.

## Decided, With The Reason

- **F5.8, the public Realtime topics.** A `realtime.messages` policy governs
  private channels only, so no migration can close a topic the browsers and the
  engine open as public. Topics traced in `src/`, `server/` and the World Hub:
  - `table:<id>` (reactions, throws, shown cards, presence from the browser;
    time bank and horse gestures from the engine), `table-observers-<id>`
    (presence), `mystery-chest-<id>` and `t-break-<id>` (engine only). Anyone
    with the public key can listen and can send. The policies in `20261210053032`
    are the step that must exist first. Still to do, in this order, in a client
    and engine change: the engine sends on the private topic
    (`HorseTableGestures`, `timeBankBroadcast`, `TournamentManagerBase`,
    `TournamentManagerEliminations` open the channel with
    `{ config: { private: true } }`); then `TableWebSocket`,
    `RealTimeResultPanel` and the chest and break listeners open private. A
    browser on the old bundle keeps listening on the public topic and misses
    engine events sent privately until it reloads, so the engine should send to
    both for one release.
  - `engine:bomb-requests` and `cash-game-waitlist` stay public: both are wake
    signals sent by the database. The engine claims a bomb pot with a
    conditional update on `tables.bomb_pot_manual_pending`, and the waiting list
    is re-read through its own rule, so a forged signal costs one read and
    changes nothing.
  - `typing:<conversation>` (messenger typing and read receipts) is public and
    keyed by an unguessable conversation id; it needs a private topic and a
    participant policy with the messenger client change.
  - Every other channel in the three codebases is a table-change subscription,
    which row policies already govern.
- **F5.10, public buckets.** 25 of 30 buckets are public. Listing is already
  closed: the only SELECT policies on `storage.objects` are "own objects",
  messenger participants, and three asset buckets that are public by design
  (`ad-creatives`, `club-assets`, `magazine-assets`) plus preset avatars.
  Overwrite is closed: every UPDATE and DELETE policy binds the uploader or the
  caller's own folder (club cards since 2026-12-08, and tighter from today).
  What remains is INSERT: "Authenticated upload to allowlisted buckets" lets a
  signed-in account create a new object at any name in `avatars`,
  `live-recordings`, `social-media`, `stories`, `uploads` and `user-media`. It
  cannot replace an existing object. Narrowing it to the caller's folder needs
  every World Hub upload path traced first (the World Hub writes several name
  shapes into `uploads` and `social-media`); not changed here. `uploads` holds
  older messenger attachments and stays public until the World Hub serves them
  through signed URLs, as it now does for `messenger_media`.
- **`commander_games` and `commander_tables`** stay readable by signed-in
  accounts: they are the public floor board (stakes, seats, table numbers) that
  the World Hub venue, display and embed pages show players. They carry two
  staff ids (`dealer_staff_id`, `assigned_by`) and no player data.
- **Table chat at anonymous tables.** No aliasing read path is needed. A row
  can no longer be written there: #13018 refuses a browser insert, and the
  engine's horse chat now refuses the table. #13018 measured 0 such rows in the
  14 days to 2026-12-09. One server writer remains outside this repository: the
  World Hub route `pages/api/club-arena/table-chat.js` inserts with the service
  role and does not read `tables.is_anonymous` (it currently selects only
  `status` from `active_tables` and then reads `table_state` from the result,
  so its send path fails before the insert). It should refuse an anonymous
  table explicitly.
- **Security linter (2026-12-09).** ERROR: three owner-rights views.
  `ca_closed_player_labels` is closed above. `tournament_players_public` and
  `hand_history_for_viewer` are owner-rights on purpose and filter by the caller
  in their own WHERE (2026-12-08). WARN: 34 anon-executable definer functions,
  all in `docs/security/anon-executable-definers.json` with a reason; 1,188
  authenticated-executable definer functions, of which the 202 whose body
  names no caller check were read (see below); 12 functions
  with a mutable search path and 3 extensions in `public`, which expose no data
  and are not changed. No table in `public` has row security disabled, and the
  linter reports no always-true policy.

## Callers Traced

- Helper predicates: one pass over `pg_policies`, `pg_views`, `pg_proc`,
  `pg_attrdef` and `pg_constraint` for each name, then all four repositories.
  The fifteen are called only by other definer functions, which run as the
  owner. No browser, engine, World Hub, Commander or worker code calls one as
  an RPC (the engine names two of them in comments only).
- Club art: `ClubsService.createClub`, `ClubCardBackfill` (HomePage sends it
  only for clubs the viewer owns), `ClubBannerService` (owner only). No writer
  in the World Hub, Commander or the workers.
- `commander_checkins`: Commander API routes write with the service role. Two
  World Hub player pages subscribe to its changes as a refetch signal.
- Tournament children: `RewardsTab`, `TournamentService`, `TournamentDealService`,
  one Realtime listener in `TablePage`; the engine and the bounty worker with
  the service role. `ca_closed_player_labels`: no code reads it.

## What A User Or Room Will Notice

- Nothing for the helper predicates, the spawn register or club art: no screen
  called the first two, and only owners wrote the third.
- A bounty list, deal vote list or final-table signal for a tournament the
  account cannot read is empty.
- The World Hub check-in and venue leaderboard pages no longer refresh the
  instant another member checks in; they still refresh on game and leaderboard
  changes and on load. Room staff are unaffected.
- A horse no longer types in chat at an anonymous table, exactly as a person
  cannot. It gestures there instead (`allInForm` already falls back).

## Verified

- `bash tests/sql/access-rules-2026-12-10/run.sh` on PostgreSQL 16: the scratch
  database is brought to production's state with the 2026-12-08 fixtures and
  migrations, then 53 cases run before and after the three migrations in merge
  order. All 53 pass after, on the first install and on a second install; all
  20 restricted cases fail before. `verify.sql` reads 10 of 10 true.
- `tests/the-access-rules-of-2026-12-10-stay-closed.law.test.ts`: 20 cases with
  the repository's vitest; mutation-checked (seven reopened rules, seven
  failures).
- `server/src/services/HorseTableTalk.test.ts`: two new cases fail on the
  previous source and pass now; `HorseTableGestures.test.ts` unchanged and green.
- The anon definer lists agree (`theTwoAnonDefinerListsAgree`,
  `a-public-reader-is-recorded-where-every-audit-reads-it`), and the 2026-12-08
  law and the closed-person law still pass.

## Not Verified, And Left

- No statement ran on production or on a schema copy. The required rehearsal is
  the first execution there; `tests/sql/access-rules-2026-12-10/verify.sql` is
  the readback.
- The scratch database has no rows of scale. `fn_ca_player_account_is_closed`
  adds one SQL function call per roster row to a probe the policy already made
  per row; time a 2,000-row roster read on Backup before the window file merges.
- Of 1,188 authenticated-executable definer functions, the 202 whose body
  names no caller check were read. Besides the fifteen
  closed here: the club data readers and the per-club player statistics readers
  delegate to a checked core (`ca_assert_player_stats_club` and the
  `_core_20261006` functions); the rest are lobby counts, policy helpers named by
  a policy or a caller-rights function (their grant is load-bearing), or
  readers of public results. Left, low: `fn_nit_check(table, account, since)`
  answers another player's VPIP at a table and is called by the browser for
  the caller's own seat and by three definer functions, so it needs a caller
  check that those three callers are read against; the five
  `fn_mystery_bounty_*` readers answer for a tournament or award id the caller
  types and should ask `fn_ca_can_read_tournament_roster` (the ids are not
  listable since `tournament_bounties` follows its tournament). Functions that
  do name a caller check were not re-audited for whether the check is right.
- `commander_tournament_points` ("anyone_read_points") is a published
  Commander league leaderboard and was not changed.
