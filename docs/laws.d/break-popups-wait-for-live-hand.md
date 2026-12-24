# tests/break-popups-wait-for-live-hand.law.test.ts

Dan 2026-12-23: Last Hand / Scheduled Maintenance (`MaintenanceBreakScreen`) and Tournament Break (`TournamentBreakScreen`) popups must never appear while the hero holds live cards in an ongoing hand. Both stay hidden while `heroHasLiveHandForBreakPopup(...)` is true and appear automatically once the hero folds or the hand ends.
