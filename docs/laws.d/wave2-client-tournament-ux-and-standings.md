# tests/wave2-client-tournament-ux-and-standings.law.test.ts

Pins the Wave 2A client tournament latency and wait-state UX hardening (2026-12-15):

1. `src/services/tournamentStandingsUpdates.ts` supports opt-in per-listener leading+trailing burst pacing (`minIntervalMs`, `urgentEvents`) with immediate urgent lifecycle, engine reconnect, and tab-visibility bypass while keeping unpaced 2-arg callers at 100ms coalescing.
2. All 11 secondary tournament standings readers (`useTournamentAddOnBreak`, `useSatelliteAwardPlan`, `TournamentDetails`, `useTournamentEntries`, `TournamentInfoPanel`, `RewardsTab`, `useTournamentPrizeFunding`, `useMysteryBountyPoolSoFar`, `TournamentHourVpip`, `TournamentBreakScreen`, `PlayerFollowSubscription`) opt into burst pacing so multi-table MTT hands do not fan out redundant PostgREST queries.
3. `MultiTablePage.tsx` and `TablePage.tsx` pre-warm moved destination tables via `warmTable(...)` across realtime seat-row inserts, `TABLE_SEATED`, rebalance navigation, and `useSeatMoveNavigation` so destination WS subscribe + seat snapshots overlap with routing/metadata reads.
4. `src/utils/boundaryHoldBanner.ts`, `TournamentHUD.tsx`, and `TablePage.tsx` suppress false `"Hand-For-Hand Play"` banners during active breaks or maintenance holds, recover `handForHand` through `TournamentHudSnapshot` on reconnect, and surface the `'final_table_deal'` boundary banner. The solo `'awaiting_balance'` and `'tournament_move'` banners were removed by owner ruling on 2026-12-22 (`tests/a-seat-move-is-never-announced-as-a-wait.law.test.ts`).
