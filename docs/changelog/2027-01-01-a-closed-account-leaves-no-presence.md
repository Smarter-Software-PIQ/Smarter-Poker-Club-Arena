# A closed account leaves no presence

Player Management's live roster (migration `20261231232220`) keeps where each account last was in `ca_presence_location` and its trail in `ca_presence_location_history`. Neither table references the account, so nothing removed their rows when an account was closed.

## What was measured (production, read only, 2027-01-01 04:05Z)

| Rows              | Whose                                                                            |
| ----------------- | -------------------------------------------------------------------------------- |
| 53 location rows  | Retired release-check accounts: profile marked deleted, still `is_online = true` |
| 193 location rows | Removed release-check accounts: no profile and no auth user at all               |
| 497 trail rows    | 17 retired release-check accounts                                                |

Seven hours earlier the first count was 27. Every release check left more. Nothing showed them: the writer refuses a closed account and every reader skips one. No real player's row was among them, because `fn_close_account` had not run since the tables were created, but it had the same gap.

## Cause

Three ways close an account, in two functions, and none deleted the rows:

1. `fn_close_account` (a person closing their own account) cleared `is_online` and left both tables.
2. `cleanup_reserved_certification_account`, retired branch, set `status = 'deleted'` and left both tables and `is_online`.
3. The same function, full removal, deleted the auth user and left the rows with no account.

## Fix (migration `20270101040658`)

Each path now deletes both rows in the transaction that closes the account, and the retired branch clears `is_online` in the UPDATE that already sets the status. Both functions are patched in place: the installed definition is checked by md5, each anchor must be present exactly once, and the result is checked by md5. Nothing else in either body changes (12 added lines, 1 changed).

The rows already left behind are removed once, in the same migration: rows whose profile is deleted, or whose account has neither a profile nor an auth user. It refuses above 2,000 location rows or 50,000 trail rows. The tables held 354 and 1,981.

No job, sweep or monitor was added.

## Not done, on purpose

About 5,940 closed profiles still read `is_online = true`. `profiles` is an engine table, and rewriting thousands of its rows was outside the risk limits for this change. No reader believes the flag without a heartbeat under five minutes old, so nothing shows them. From this migration on, no closure path leaves the flag set.

A report that reaches the writer in the instant an account is being closed can still land after the delete; the writer checks the profile without locking it. Closing it would put a lock on `profiles` in a call every signed-in browser makes, which is not worth it for a row nobody can read.

## Proof

- `scripts/ci/test-a-closed-account-leaves-no-presence-postgres.py` (a step of `migration-pg17-proofs.yml`): red before and green after for all three paths on the production bodies, the settlement's four cases, the ceiling refusal, grants unchanged, a second install refused.
- `tests/a-closed-account-leaves-no-presence.law.test.ts`.
