# tests/prize-liability-covering-indexes-keep-funding-watch-fast.law.test.ts

Pins the partial covering indexes idx_chip_ledger_prize_liability_to_cover and idx_chip_ledger_prize_liability_from_cover on public.chip_ledger so fn_ca_free_buy_funding_watch and fn_ca_guarantee_funding stay Index-Only Scans under cold-buffer load and cannot regress to 60s statement timeouts.
