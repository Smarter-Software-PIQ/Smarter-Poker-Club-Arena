# tests/a-horse-is-never-a-lightning-or-collusion-signal.law.test.ts

`fn_lightning_integrity_scan` excludes Horse players from pair signals and the `ca_collusion_signals` mirror (preserving single-player `SESSION_LENGTH` findings), existing non-cleared Horse pair rows in `lightning_integrity_signal` are closed, and `ca_collusion_signals` refuses any inserted or updated Horse pair (Dan, 2026-12-22: "there can never be collusion if its against a horse").
