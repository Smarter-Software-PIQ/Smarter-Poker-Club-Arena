# tests/a-frozen-tournament-door-says-when-it-opens.law.test.tsx

BUG-8D358E96, 2026-12-23: a player refused by the maintenance freeze on a tournament was told only "Try Again In A Few Minutes" and pressed Late Register repeatedly through one break. Every tournament Register and Late Register door shows "Opens In m:ss" and is held while `fn_entry_purchases_frozen()` refuses entry, reopens by itself, and the refusal names the wait. The refusal keeps its `platform_frozen` reason, so it is counted by PlayersRefusedDuringFreeze.
