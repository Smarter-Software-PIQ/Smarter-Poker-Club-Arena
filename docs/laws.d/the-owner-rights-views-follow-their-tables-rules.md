# tests/the-owner-rights-views-follow-their-tables-rules.law.test.ts

Supabase's advisor marks `public.tournament_players_public` and
`public.hand_history_for_viewer` ERROR (security_definer_view). Both read with
their owner's rights on purpose and other laws hold them there: each masks
what its reader may not read raw (a closed person's name, another seat's real
id in an anonymous hand), and its table's RESTRICTIVE policy hides the rows the
view exists to show masked. Owner rights make the view's own WHERE the only
rule its rows pass. Since 2026-12-16 the roster view carries an inline copy of
the club, union and private-tournament rules instead of calling
`fn_ca_can_read_tournament_roster`. Measured live on 2026-12-17 the copy
matched the table's rule exactly (27 tournament scopes, anon and six signed-in
personas, 0 rows differ). This law ties the copy to its source: a migration
that changes `fn_ca_can_read_tournament_roster`, `fn_poker_can_read_games`,
`fn_club_scope_ids` or `fn_union_oversees_club` must redefine the roster view
in the same file; every definition keeps the caller, tournament and private
checks; the hand viewer admits only hands the caller was dealt into; and no
later migration gives any other view owner rights.
