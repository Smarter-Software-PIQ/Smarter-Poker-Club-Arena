# A Guarantee Overlay Is Journaled Once

Lane: tournaments. Found by the funded multi-day settlement rehearsal on 2026-12-17; not specific to multi-day.

## What Broke

A guaranteed tournament whose pool is short at the entry close cannot close its entries. In the rehearsal (guarantee 1,000, pool 540, overlay 460 from the club treasury) `fn_close_tournament_entry_window` was refused at commit: `REFUSED: balance_moved_without_its_ledger_row account=club_treasury:... balance_delta=-460.00 ledger_net=-920.00`. Production has funded no overlay since 2026-11-05 (read 2026-12-17: `tournament_escrow.overlay_in > 0`, last `2026-11-05 18:22`), and since `20261114161610` every overlay moves at the entry close through this path, so the defect is latent: it fires the first time a short pool reaches its close.

## Cause

`fn_apply_prize_guarantee_before_atomic_proof` debits `clubs.chip_treasury` (or `union_wallets.chip_balance`) with `app.ledger_counterparty = prize_liability` and no autoskip, so the bank's `fn_ca_autoledger` trigger journals the debit. `fn_ca_apply_prize_guarantee_core` then writes the canonical keyed leg `tourney:<id>:guarantee_overlay`, which `fn_apply_prize_guarantee` requires to be the one exact journaled credit. Two legs, one balance move. `fn_ca_fund_overlay_on_lock` already stands the autoledger down around its own debit; this path never did.

## Fix

Migration `20261217171731_a_guarantee_overlay_is_journaled_once.sql` (ordinary install, one function body patched in place over its pinned production source, md5 `4fae411484fe9f2071947e0fe924ebb0`): the bank debit runs with `app.ledger_autoskip_clubs` and `app.ledger_autoskip_union_wallets` on, restored after it. The core's keyed leg is the debit's only journal row. Claim row, union-to-club fallback, missing-bank refusal, union wallet transaction, escrow and pool proofs are unchanged.

## Hardening

- Law `tests/a-guarantee-overlay-is-journaled-once.law.test.ts`.
- The funded settlement rehearsal (`scripts/dev/rehearsals/20261217152718_a_resumed_multi_day_event_settles_with_funded_entries.verify.sql`) funds a 460 overlay through `fn_close_tournament_entry_window` with every production trigger armed.
- No damage to settle: no overlay has been funded since 2026-11-05, and a refused close commits nothing.
