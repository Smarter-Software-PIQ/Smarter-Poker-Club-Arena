# Six Diamond writers read the running supply (2027-01-01)

**What was wrong.** Six database functions filled one informational column, `ca_mint_ledger.supply_after`, by adding up every Diamond movement ever made. That same sum stopped the first 55 VIP Diamond expiries at their time limit on December 31. `fn_ca_burn` was fixed for it (`20261231120927`); these six kept it. One sum took 721 ms on January 1 and it grows with the register.

| Function                            | When it paid the sum                                          | Uses, December 29 to 31 |
| ----------------------------------- | ------------------------------------------------------------- | ----------------------- |
| `fn_ca_journal_profile_deletion`    | a profile with Diamonds is deleted                            | 224                     |
| `fn_diamond_spin_settle_day`        | a profitable Diamond Spins day settles                        | 7                       |
| `fn_diamond_spin_book`              | a throwable, time bank or rabbit hunt is used, not every spin | 0                       |
| `fn_ca_diamond_sweep_cash_rake`     | twice for each sweep                                          | 0                       |
| `fn_poker_diamond_tournament_drain` | a fee, surplus or overlay goes to the house                   | 0                       |
| `fn_poker_diamond_spin_draw`        | the house tops up a Spin, or takes its surplus                | 0                       |

**What changed.** All six read `smarter_private.fn_ca_diamond_supply()`. It reads the running supply that the register's own trigger keeps in the same transaction as each movement, and falls back to the register when the opening row is missing. No amount, balance, refusal, reason or grant changed.

**What still adds up the register, on purpose.** `fn_ca_mint_supply`, the cash rake sweep's own identity check and the audits. None of them compares it with the running supply, so none would find a wrong one. Only a direct write by the database owner can part the two (replica mode, the trigger switched off, a hand edit). A separate change compares them every hour.

**Proof.** `tests/unit/diamondWritersReadTheRunningSupply.pg.test.ts` plays production's own functions on PostgreSQL before and after: the same register rows, wallets, house, custody and answers, and the register added up once less for every sum removed. It then carries any later migration onto them and asks again, so a rewrite that brings the sum back fails (`tests/helpers/laterBodies.ts`, the same file as in #15651).

**Order.** `20270101062952` (four functions and the helper) first, then `20270101063514`, which refuses to install without it.
