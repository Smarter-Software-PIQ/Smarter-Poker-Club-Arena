# 2026-12-10: Atomic Functions For Promo Codes, The Commander Desk, Tournament Payouts And Club Funding

Continuation of the 2026-12-08 security review (lane CA-DB2). Every table,
function, trigger and grant named here was read from production's catalog on
2026-12-10 (no user rows). Nothing was applied by hand: each migration reaches
production only by merging to protected main.

## Cause

Four application paths did a read, a decision and a write as separate requests
to the database, so two requests at once (or one that stopped half way) could
leave a state no single request would allow. Two definer readers answered about
whatever id the caller typed.

| Path                                                                                                  | Line that decided                                                              | What could happen                                                                                                         |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| World Hub `pages/api/promo/redeem.js`, `redeem-promo-code.js` with `src/lib/promo/promoRedemption.js` | the redemption INSERT and the `times_used` conditional UPDATE are two requests | a stopped route leaves a redemption with no use taken (the account is locked out of the code) or the reverse              |
| Commander, about eighteen routes and `src/lib/commander/deskCustomizationWrite.js`                    | read the whole `desk_customization`, write the whole value back                | two saves at once erase one another (markers, fills, the device credential version)                                       |
| Commander `pages/api/tournaments/[id]/payout.js` `refuseIfOverPrizePool`                              | read the recorded total, compare, write                                        | two saves at once together record more than the prize pool                                                                |
| `fn_ca_fund_club`                                                                                     | no lock; `ca_mint_policy` met only by the deferred commit trigger              | two issuances committing together pass the rolling ceiling; an over-policy funding writes everything before it is refused |
| `fn_nit_check`                                                                                        | no caller check, executable by `authenticated`                                 | any account reads any player's VPIP                                                                                       |
| `fn_mystery_bounty_awards`, `_inventory`, `_leaderboard`, `_offer`, `_table_state`                    | no caller check                                                                | chests, prizes and winners of a private club tournament readable by an outsider                                           |

## Fix

| Migration                                                                    | Install                                           | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------------------------------------------------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `20261210071226_promo_code_redemption_claims_a_use_in_one_transaction`       | ordinary                                          | `fn_promo_code_claim(code, account)`: one transaction locks the code row, refuses inactive, expired, used-up and already-redeemed, inserts the redemption and adds the use. `fn_promo_code_release(code id, account)`: the undo when the reward cannot be applied, refused once a reward is recorded. Grants nothing. service_role only.                                                                                                                                                                                   |
| `20261210071232_commander_desk_value_is_patched_by_key_under_a_row_lock`     | ordinary                                          | `fn_commander_desk_patch(venue, path, value, expected_updated_at default null, updated_by default null)`: sets (NULL removes) one top-level or second-level key under the room row lock and stamps a new `updated_at` (returned). With `expected_updated_at` it applies only to the version read (`desk_changed` otherwise). Creates the row for a room without one. service_role only.                                                                                                                                    |
| `20261210071238_commander_tournament_payouts_recheck_the_total_under_a_lock` | ordinary                                          | `fn_commander_record_tournament_payouts(tournament, rows, ceiling)`: per-tournament advisory lock, re-reads the recorded total inside the transaction (cancelled entries counted as the route counts them), writes all rows or none, refuses a rise over the ceiling; a correction downwards always passes. The ceiling stays `payoutCeilingFor` in the route (one prize-pool definition). An advisory lock, not a tournament row lock: `update_tournament_stats` locks the tournament after the entry. service_role only. |
| `20261210071250_nit_check_and_mystery_bounty_readers_ask_who_is_calling`     | ordinary                                          | Pinned preimages. `fn_nit_check`: a non-server caller asks about its own account only (42501 otherwise); `fn_nit_enforce` and `fn_nit_evictions` (service only) unchanged. The five readers filter each row by `fn_ca_can_read_tournament_roster`. Grants unchanged.                                                                                                                                                                                                                                                       |
| `20261210071256_admin_second_factor_proof_epoch`                             | ordinary (one-row table, catalog-only ADD COLUMN) | `user_mfa_factors.proof_epoch integer DEFAULT 0`, nullable. No grant: `authenticated` holds SELECT on six named columns only.                                                                                                                                                                                                                                                                                                                                                                                              |
| `20261210073440_club_funding_asks_the_mint_policy_before_it_mints`           | ordinary                                          | Anchored edit of `fn_ca_fund_club` (md5 pinned): takes `pg_advisory_xact_lock(hashtext('ca_mint_ledger:chips'))` before the club row (the order `fn_ca_mint` uses) and refuses P0403 over the per-operation or rolling 24-hour chip ceiling before any write. Inside policy it writes exactly what it wrote before.                                                                                                                                                                                                        |

Policy numbers (2026-12-10): per operation 10,000,000 chips, rolling 24 hours
25,000,000 (unchanged since 2026-10-06). Fourteen fundings are registered, the
largest 688,458.55, median 228.50: no routine owner funding is refused.

### Merge Order

All six are ordinary installs and depend only on installed objects
(`fn_caller_is_engine`, and `fn_ca_can_read_tournament_roster` from
`20261208170417`). They install when the branch merges, after the 04:15 end of
the nightly schema freeze and outside minute :50 to :03 UTC. The branch sits on
lane CA-DB's branch (PR #13056); merge that first.

### What Each Application Route Should Call

Nothing changes for a route until it calls the function; each is a follow-up in
its own repository.

- World Hub promo routes (service role, after the session check):
  `rpc('fn_promo_code_claim', { p_code: code, p_account_id: user.id })`. On
  `ok: false` answer by `reason` (`not_found`, `inactive`, `expired`,
  `already_redeemed`, `cap_reached`). On `ok: true` grant the reward, then write
  `reward_applied` on `redemption_id`. If the grant fails:
  `rpc('fn_promo_code_release', { p_promo_code_id: promo_code_id, p_account_id: user.id })`.
  `claimPromoCodeUse` / `releasePromoCodeUse` and the separate INSERT retire.
- Commander desk writers: `rpc('fn_commander_desk_patch', { p_venue_id, p_path: ['<key>'] or ['<key>', '<sub>'], p_value, p_expected_updated_at, p_updated_by })`.
  Pass `p_expected_updated_at` (the `updated_at` read) when the new value was
  computed from the old one; answer `DESK_CONFLICT_BODY` (409) on `desk_changed`.
  Omit it for a plain set of one key.
- Commander `payout.js` (single and bulk): compute the ceiling with
  `payoutCeilingFor`, then
  `rpc('fn_commander_record_tournament_payouts', { p_tournament_id, p_rows: [{ entry_id, payout_amount, payout_position, finish_position, status }], p_ceiling })`
  in place of `refuseIfOverPrizePool` plus the separate updates. Answer
  `payouts_exceed_prize_pool` as `PAYOUTS_EXCEED_PRIZE_POOL` (400).
- `fn_ca_fund_club`, `fn_nit_check`, the mystery readers: no caller change.

## Proof

`tests/sql/atomic-functions-2026-12-10/run.sh` (native PostgreSQL 16): 48
cases before, after and after a second install, including four two-session
races (promo last use, desk two keys, payout ceiling, funding rolling ceiling).
All 24 restricted and race cases fail before and pass after. Law:
`tests/the-atomic-functions-of-2026-12-10-hold.law.test.ts`.

## What A Player Or Room Notices

Nothing until the routes call the functions, except: an outsider no longer
sees the chests, prizes or winners of a private club tournament (a member, the
owner, union readers and everyone for a platform tournament see the same as
before); and a funding over the mint policy is refused at once with its reason
instead of at commit.
