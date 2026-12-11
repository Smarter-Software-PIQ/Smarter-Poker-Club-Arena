# 2026-12-10: A Promo Disbursement Pays Once Per Retry Key

Security lane W1-C, branch `claude/security-money-races-2026-12-10`: abuse and
race resistance of the chip and diamond paths and the signup bonus. Every body
below was read from production's catalog (`pg_get_functiondef`, read-only) on
2026-12-10. No money function was called against production.

## The Defect And The Fix

`fn_promo_disburse` pays union and club promo chips: the owner's send, the 25
chip signup bonus, the 25 To 1K bonus, the Midway weekly promo, relaunch and
announcement awards, play grants. It is idempotent on its op id only by reading
`chip_transactions` for a `promo_disbursement` row with that op id, and it read
that receipt before any lock; no unique index backs it. Two calls with one key
could both read "no receipt", and the second, after waiting on the union wallet
row, debited the wallet and credited the player again. Reproduced on a real
PostgreSQL with production's definition: 1,000 promo chips, two 25-chip calls
with one key, 950 left and 50 paid.

`20261211012506` (ordinary install, one function body, pinned to production's
md5 `05904c3ee91fd2929cc9e7acadfa0796`) takes
`pg_advisory_xact_lock('promo-disburse-op:' || op)` before the receipt read. The
second call waits and returns the first receipt. Nothing else changes.

Pinned by `tests/a-promo-disbursement-pays-once-per-retry-key.law.test.ts`;
proved by `tests/sql/money-races-2026-12-10/run.sh` (CI accounting shard 4).

## What Was Read And Found Sound

| Function                                                                                                   | Lock                                                       | Idempotency                                                    | Amount                                                                                  | Caller                                    |
| ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------- |
| `atomic_table_buyin`                                                                                       | shared break lock, seat/club locks in the gate             | entry purchase receipt per key                                 | NaN/Infinity/sub-cent refused; `<= 0` refused in the gate; Diamond path integer 1..2^31 | `auth.uid() = p_user_id` or engine        |
| `atomic_table_rebuy`                                                                                       | as above                                                   | receipt, key required                                          | `> 0`, hundredths, finite                                                               | same                                      |
| `fn_take_seat_and_buy_in`                                                                                  | tournament seat acquisition lock                           | gate                                                           | table-priced                                                                            | `auth.uid()`                              |
| `fn_unregister_from_tournament` (both)                                                                     | exact unregister core                                      | request id required (2-arg)                                    | from the entry                                                                          | `auth.uid()`, live session                |
| `fn_cashier_batch_transfer` and its five sends                                                             | per-op advisory lock, club lanes, ordered member row locks | `cashier_rpc_operation_intents` and per-kind unique op indexes | `> 0`, `<= 1e9`, hundredths                                                             | cashier role and downline                 |
| `fn_union_send_to_member`                                                                                  | core                                                       | `ca_op_claims`                                                 | core                                                                                    | core                                      |
| `send_wallet_diamond_transfer`                                                                             | both profiles locked in id order                           | `(sender, request_id)` receipt                                 | integer `> 0`, overflow refused                                                         | `auth.uid()`, accepted friend, collateral |
| `fn_crash_cashout`                                                                                         | host config and round row locks                            | settled once by round status                                   | multiplier floor                                                                        | round owner                               |
| `fn_wheel_claim_chip_prize`                                                                                | pool lock, `paid_at`                                       | prize key                                                      | reserved amount                                                                         | prize owner                               |
| `claim_daily_challenges`, `fn_ca_daily_bonus_claim`, `fn_purchase_feature_v2`, `fn_purchase_time_banks_v2` | row/advisory locks                                         | request ids                                                    | server-priced                                                                           | `auth.uid()`                              |
| `redeem_referral_code`                                                                                     | none                                                       | unique `referee_id`, idempotent diamond references             | fixed 100/100                                                                           | `auth.uid() = p_referee_id`               |
| `fn_ca_signup_bonus` (and its triggers, `fn_ca_kingfish_signup_bonus`)                                     | membership lock, per-user advisory lock                    | fixed op per user, `sp_signup_welcome_back_awards` PK          | fixed 25                                                                                | service only                              |
| `atomic_chip_transfer`, `fn_wallet_type_transfer`                                                          | -                                                          | -                                                              | -                                                                                       | retired: always raise                     |
| `fn_promo_code_claim`                                                                                      | code row lock (20261210071226)                             | redemption with its use                                        | -                                                                                       | service only                              |

Multi-account signup bonus: a person is identified by a server-verified phone
(`ca_signup_promo_verified_phones`, written only in service context; the
browser cannot set `phone_verified`, and a changed number drops it) and by
every device id the account has used. `fn_ca_signup_promo_claim_identity`
claims each phone and device hash in `ca_signup_promo_identity_claims`, whose
primary key `(identity_kind, identity_hash)` refuses a second account; the
unique index `uniq_profiles_verified_phone` keeps one verified owner per
number. Same IP is a review flag by the owner's 2026-12-03 rule, not a refusal;
unchanged. Production: 157 awards, no phone awarded twice.

## Found, Not Changed

- `redeem_referral_code` pays 100 diamonds to the referee and 100 to the
  referrer for any new account, with no phone or device identity: a referrer
  with many fresh email accounts could farm it. Production has 0 redemptions
  and 0 anonymous accounts. Who is eligible for referral diamonds is an
  eligibility rule with no owner ruling found, so it is reported, not changed;
  binding it to the same phone/device identity claim as the signup bonus is the
  ready fix. Its `max_uses` check is unlocked (a code could exceed its cap by
  concurrent redemptions; each redeemer still once).
- `fn_promo_disburse` rounds a sub-cent amount to hundredths instead of
  refusing it; both legs use the rounded amount, so nothing is created or lost.
  Left as is because computed callers (the Midway weekly promo) may depend on it.
