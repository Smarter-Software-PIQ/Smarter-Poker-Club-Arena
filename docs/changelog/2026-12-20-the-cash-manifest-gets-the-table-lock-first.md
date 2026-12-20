# Give the next cash hand first use of the table row

On December 20, the 10:06 UTC Hold'em hand (nine players to eight)
and 11:13 Omaha hand (six to five) ran 1,511 and 3,673 ms over the
planned interval. Both were folds with a player leaving during the push.

## Why the previous fix missed these hands

The December 17 cash-out change assumed only the foreign key's key-share
lock mattered. The installed fn_cash_capture_hand_manifest explicitly reads
the table FOR SHARE. It conflicts with the cash-out's FOR NO KEY UPDATE.
PostgreSQL recorded the manifest and sit-out waiting on the same tuple.
A 3,804 ms cash-out held up the first table even after the bounded sweep
returned. The second table was playing ordinary cash in a Lightning-capable
cluster. Its sweep waited through the whole 4,899 ms cash-out. These traces
identify the dependency. They do not explain every millisecond inside the
wallet transaction.

## Ordering and custody

- ServerTableEngineSeating keeps the early exit during the push when there
  is no competing hand. On a continuing table ServerTableEngineDealing
  registers each confirmed held departure in processLeavePending before
  reading the roster. The normal and post-add-on sweeps give the next
  manifest first use of the row. The exit proceeds on the manifest reply,
  the end of that pass or the existing rest deadline, whichever comes first.
  No new wait is added to the deal. The deadline never authorizes money.
- The in-flight registry excludes that exact occupancy from the deal and
  from duplicate sweeps. The drain owns the work. The original request,
  seat identity, lifecycle and maintenance checks still apply. The same
  voluntary transaction decides the payout. A refusal preserves the stay
  or Lightning outcome, an unknown receipt quarantines the chair, and only
  a verified commit announces the departure. A halted anchor, unread mode,
  existing blind-off or deferred Lightning leave keeps its original route.
- The 1,500 ms wait used to start after enumeration. The sweep now charges
  the read against the same budget and still requires its result. No
  transaction is canceled and no table or wallet lock is weakened.

## Regression protection

ALeavingSeatsCashOutDoesNotHoldTheDeal.law.test.ts failed on both table
modes and the 450 ms enumeration case on 14565618f9. It drives the real
dealer, sweep, manifest and cash-out code down to controlled RPC replies.
It checks single dispatch, late outcomes, seat replacement, lost authority,
the no-manifest deadline and drain ownership. The cash-out may still take
time, and a missing or failed manifest still has to be resolved before play.
There is no change to the alert, pause, database or payout rules.
