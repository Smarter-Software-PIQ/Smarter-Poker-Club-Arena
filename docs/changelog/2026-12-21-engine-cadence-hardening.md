# Engine cadence hardening: move-pause pre-warm, break-thaw stagger, cadence histograms, and cosmetic talk isolation

Four permanent engine cadence improvements backed by production telemetry from December 21:

1. **Tournament `tournament_move_pause` hand-number pre-warm (`ServerTableEngineDealing.ts`):** Fires roster-independent `ensurePreparedHandNumber()` before entering `awaitPauseGate()` on a balance move pause so the ~160 ms `fn_f06_allocate_hand_number` RPC overlaps the seat-move transaction instead of running serially after release.
2. **Cross-tournament synchronized break-thaw stagger (`GameServer.ts`):** Spreads concurrent tournaments resuming from the hourly `:55–:00` break by 25 ms each (capped at 150 ms; 0 ms for a single tournament) so table-0 DB reads from 10+ tournaments do not collide on the exact same millisecond.
3. **Prometheus cadence stage histograms (`engineInstruments.ts`, `CashDealGap.ts`):** Exports `poker_next_hand_cadence_over_budget_total{mode}` and bounded `poker_next_hand_cadence_stage_ms{mode, stage}` whenever a non-excluded dealt hand exceeds the 250 ms cadence budget.
4. **Cosmetic `horse_table_talk` isolation (`ServerTableEngineSettlement.ts`):** Moves non-financial gesture/chat detachment strictly after `dealReady` and `table_unlock` so it can never queue ahead of `deferred_sitouts`, `leave_pending`, or the next-hand barrier.
