# A money finding of any real club reaches the owner (2027-01-02)

## What was wrong

`fn_ca_raise_drift_incident` is the one door of every money finding. It asked `fn_ca_is_midway_scope`, which held a list: Midway Union's clubs and Deep Stack Society. A finding about any other club, every club on its own included, was dropped with no row, no warning and no count. The quick reconcile skipped those clubs for the same reason. The list dates from August 31, 2026, when Midway was the only union with findings; Deep Stack Society was added by hand on September 4 after its findings were lost the same way.

## What had been dropped, counted before the door was opened

Read only, the 30 days to January 2:

| Kept by                | Real clubs | Test clubs |
| ---------------------- | ---------- | ---------- |
| `financial_alerts`     | 1          | 2          |
| `ledger_reconcile_log` | 0          | 2          |

The real one was an event of Alaska Aces that had dealt nothing for 201 minutes on December 30. It dealt again three minutes after the alert, finished, and paid 36.00 of 36.00. Nothing is owed.

Checks that keep no record of what they sent were asked again for the 16 real clubs that were outside the list (3 open, 13 closed): none of them had a finding. Two kinds cannot be counted afterwards: the hand-by-hand warnings of the settlement itself, and the game figures raised when a host opens a page. So opening the door sends the owner nothing old.

## What changed

- `smarter_private.club_is_a_test(club)` is the one rule: whose club is it. A release check deletes its temporary owner when it ends, so the reserved identity is asked as well as the live account.
- A finding is left out only when every place it names is a test. One that names no place, a place nobody can find, or a real club beside a test one, is filed.
- The owner's daily figures (`sp_counted_club_ids`) ask the same rule. They had counted 11 closed test clubs whose temporary owner was gone.
- The weekly alarm drill proved the door with a club that no longer exists. It now names a test club.

Nothing is filed by installing this and no row is changed. Who is told does not change.

## Proof

`tests/a-money-finding-of-any-real-club-reaches-the-owner.pg.law.test.ts` runs production's own bodies on PostgreSQL: dropped before, filed and told after exactly as for a union club.
