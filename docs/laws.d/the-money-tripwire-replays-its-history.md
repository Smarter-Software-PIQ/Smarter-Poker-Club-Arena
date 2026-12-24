# tests/the-money-tripwire-replays-its-history.law.test.ts

2026-12-24: A migration that replaces `fn_ca_money_tripwire` must call `fn_ca_money_tripwire_replay_gate` after the replacement and before its COMMIT (`20261224171347`). The gate dry-runs the new rule over the last 30 days of the real ledger and rolls the migration back when it would have frozen ordinary business, as the 2026-12-23 rule did over 2,355,159.70 chips of Horse top-ups. The freeze evidence function checks the owner first, only reads, and never opens or clears a freeze.
