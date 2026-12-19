# tests/client-standings-single-pass-and-table-chat-filter.law.test.ts

Client reads on `public.tournament_players_public` (`readTournamentStandings`, `readMyLiveStandings`, and `readPublicWinners`) must fetch single-page (`< 1000` row) results without PostgREST `{ count: 'exact' }` double view execution, falling back to `{ count: 'exact', head: true }` (or page-1 verification) only when the page limit is saturated, and `TableWebSocket` must never subscribe to `public.table_chat` `postgres_changes` with an empty `tableId` or on a known-anonymous table.
