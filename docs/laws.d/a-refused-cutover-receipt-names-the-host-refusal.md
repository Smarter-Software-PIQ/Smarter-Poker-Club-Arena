# tests/a-refused-cutover-receipt-names-the-host-refusal.law.test.ts

When the durable Hetzner release step fails, its receipt (failed_stage, then ca_engine_deploy_attempts.reason) carries the release transaction's first FATAL line, bounded to 200 characters, so every refused cutover names its host cause in the ledger and the daily digest instead of only "failed at stage observe (exit 1)" (seven refusals in thirty days, each with a different cause readable only in the Actions log).
