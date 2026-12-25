# tests/every-lightning-legality-refusal-is-classified.law.test.ts

Exhaustively classifies every refusal arm in public.fn_lightning_player_legality into disjoint TRANSIENT_OR_BOUNDED, BLIND_OFF_EXEMPT, or TERMINAL_WITH_WAIVER sets, mechanically verifying fn_lightning_hands_owed guards, waiver parity, canonical lock order, observation-only alerts, and PG 17 proof coverage.
