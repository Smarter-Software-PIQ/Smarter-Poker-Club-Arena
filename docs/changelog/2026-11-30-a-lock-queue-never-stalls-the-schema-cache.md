# A Lock Queue Never Stalls The Schema Cache, An Internal Error Never Strands A Rake

Date: 2026-11-30. Migration `20261130132056`. Law `tests/a-lock-queue-never-stalls-the-schema-cache.law.test.ts`.

## Incidents Closed At Their Source

| Incident | Alert | Cause |
| --- | --- | --- |
| c26a3152 | PokerSettlementBlocked | 1 |
| c47b3df7 | ServerTableEngine.authoritative_hand_unreachable | 1 |
| 3137e72c | postHandTasks.hand_history_failed | 1 |
| e8dfb34d | HorseFleetThroughputPolicyUnknown | 1 |
| 7e27739d | PagerDeliveryFailing | 1 |
| 7afab1ba | bank_obligation_terminal_refusal | 2, 3 |
| 6a530715 | 0.09 chip drift: unknown | 2, 3 |
| c01809b7 | fn_post_commit_stranded_watchdog | 2, 3 |
| 24cc0da7 | weekly_club_accounting | 4 |

## 1. The 03:22 Chicago Schema Cache Outage

Read from the Postgres log. At 09:22:00 UTC the hourly cron `union-pnl-inventory-layer-precompute` (job 507) reached an unbounded `TRUNCATE` of `union_pnl_inventory_seal_layers` and its two siblings. The Monday `weekly-union-books` run was reading them, so the ACCESS EXCLUSIVE request queued for 177.8 s. A queued ACCESS EXCLUSIVE blocks every new reader, including PostgREST's schema-cache load, which the authenticator's 8 s lock timeout cancelled every 10 s: 18,570 PGRST002 between 09:22:09 and 09:25:19 UTC, and every engine RPC returned 503 for three minutes.

Consequences: hand #61500474 (table 83217d78) exhausted 13 identical attempts and was disposed whole (no hand history, no commit, no unaccounted seat exit, so no player money moved); seven settlements read as blocked; the horse admission policy could not be read; Alertmanager could not reach the operational inbox.

Fix: the three functions with that TRUNCATE (`fn_union_pnl_inventory_layer_precompute`, `fn_union_pnl_inventory_seal_advance`, `fn_union_pnl_inventory_snapshot_save`) take their lock through `smarter_private.fn_try_lock_for_truncate`, which waits at most 2 s. The precompute skips that tick; the two weekly-close steps refuse with 55P03, which their callers already retry. Row DELETE was rejected because the snapshot table holds 7.3M rows.

## 2. An Internal Error Is Not A Money Rule

Hand d0314319 (table 8cc3373b, #61498287) stored a 0.09 rake. Banking it failed with `XX000: cannot find parent statement on pldbgapi2 call stack`, an internal error from the preloaded `plpgsql_check` extension (seen before on 2026-09-11). The banker's classifier only treated classes 40/53/57/08 and 55P03/55006 as retryable, so the rake was held as "a rule no retry can change". Both bankers now retry XX000 up to five times; after that it is held terminal as before, so a deterministic bug still cannot pin a table.

## 3. A Held Obligation On A Closed Table Is Still Asked Again

The re-ask after a code change only ran from the next hand of the same table. That feeder table closed at 08:49 UTC, so the 0.09 had no next hand and was stranded (the 0.09 drift and the stranded watchdog). The re-ask now also covers held obligations whose table is closed, from any table's hand pass, through the same idempotent banker. Installing this migration is itself the money-law change that re-asks it.

## 4. A Certification Club Has No Audience

`fn_accounting_invoice_party_users` excludes reserved certification identities by design. Clubs Cert HU 58868468, Cert HU 61667112 and Cert HU 00375395 are made only of those identities, so their weekly statements resolved to nobody and failed with `accounting_invoice_recipient_missing`. A party empty only because every person of record is a certification identity is now recorded and marked sent with no message. Any other empty party still refuses.
