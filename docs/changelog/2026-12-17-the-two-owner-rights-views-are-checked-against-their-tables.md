# The Two Owner-Rights Views Are Checked Against Their Tables (2026-12-17)

## Finding

Supabase's security advisor on PokerIQ-Production lists two ERROR findings,
both `security_definer_view`:

| View | Who can read it | Who reads it in the app |
| --- | --- | --- |
| `public.tournament_players_public` | anon, authenticated | tournament HUD, live standings, results page, series panel, reward motion (`readTournamentHudSummary`, `readTournamentStandings`, `myLiveStandings`, `TournamentResultsPage`, `readSeries`, `rewards.js`) |
| `public.hand_history_for_viewer` | authenticated only | hand history and previous-hand review, settings hand export, tournament results, admin stats (`HandHistoryService`, `TableService`, `SettingsPage`, `TournamentResultsPage`, `AdminStatsService`, `StatsExport`) |

## Decision: Keep Owner Rights

Turning either view to `security_invoker = true` breaks the protection it
exists for, and two existing laws refuse it:

- `tournament_players` hides a closed person's rows from ordinary readers with
  a RESTRICTIVE policy, and anon cannot read the `profiles` columns that say
  who is closed. A caller-rights view would drop those placements from
  results (seen in production on 2026-11-10, "permission denied for table
  profiles").
- `hand_history` hides anonymous hands from direct reads with a RESTRICTIVE
  policy, because the raw row carries every seat's real id. The viewer returns
  the same hands with other seats aliased. A caller-rights view would return
  none of them.

Moving the logic into a SECURITY DEFINER function behind an invoker view would
clear the advisor but cannot be inlined, which is the per-row cost the
2026-12-15 and 2026-12-16 migrations removed (18.5% of live database CPU).

## Proof That No Row Skips Its Rule (Read Only, Production, 2026-12-17)

For every tournament scope that has players (27 scopes, two tournaments each),
the rows `tournament_players_public` returns were compared with the rows the
table's own rule admits (`user_id = auth.uid()` or
`fn_ca_can_read_tournament_roster(tournament_id)`), as anon and as six
signed-in personas: union owner and platform admin, club owner, active member,
suspended member, club co-owner/admin, and a profile with no membership.
0 tournaments differ.

`hand_history_for_viewer` filters with the same test as the
`hand_history_authenticated_select` policy (the caller is in `players`) and is
not granted to anon.

## Hardening

`tests/the-owner-rights-views-follow-their-tables-rules.law.test.ts` ties the
roster view's inline copy of the club, union and private-tournament rules to
the four helpers it copies, pins both views to a caller filter, and refuses
owner rights for any other view.
