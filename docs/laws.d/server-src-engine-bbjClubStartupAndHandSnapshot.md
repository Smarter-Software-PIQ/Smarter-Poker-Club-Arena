# server/src/engine/bbjClubStartupAndHandSnapshot.law.test.ts

Locks that `ServerTableEngineBase` seeds `clubRakeDefaults` immediately from `loadTable()` (`tableData.club_rake_defaults`) to eliminate the Hand-1 startup race, and that both `ServerTableEngineDealing` and `LightningHandHost` stamp `bbj_rake_enabled` into `hand_history.cash_rake_policy` so mid-hour club switch toggles never cause false lookback drift.
