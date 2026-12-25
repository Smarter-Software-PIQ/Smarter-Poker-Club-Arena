# Read one member's fee history during cash settlement

On December 21 UTC two voluntary cash-outs timed out in
fn_ca_promo_original_entry_fee_events at 02:02 and 02:06. A table closing
at 03:28 also timed out inside fn_ca_promo_fee_events. The wallet ledger
trigger calls the live fee settlement before releasing principal. A slow
payment can occupy the seat boundary when the dealer needs the next roster.
The ledger check must still run, including when a snapshot is stale.

## Why the earlier indexes were insufficient

PR #13578 added member indexes for tournament fee history. The planner
could still join each individual charge through the unique source ledger
key. A read-only plan on a member with 415 entry fees did 415 such lookups
and read 635 blocks there. A separate 300-row sample of the cash path read
207 blocks probing retained hand clocks. The existing player index lacked
the hand, club and amount. The clock primary key lacked the acceptance time.
These observations identify unnecessary work. They cannot assign every
slow deal to a single database function.

## Change and safeguards

The entry reader orders each filtered input by charge before joining it.
The separate subqueries prevent a lookup into the full entitlement table
for every fee. The measured replacement used one merge join with both
member indexes. An EXCEPT ALL comparison in both directions returned no
differences across the 415 rows. Cache conditions differed between plans.

Two concurrent covering indexes supply the columns the existing cash
reader needs. The measured heaps were 562,920 and 17,363 pages. No index
is removed. Installation checks validity and exact definitions before
replacing the owner-only SQL reader, refuses a changed preimage and calls
the function before commit. The cohort, earning interval, clock precedence,
charge and member identity, refund amount and ticket return rules stay
the same. No payout, deadline, seat authority or alert threshold changes.

The existing native promo profit suite compares the complete multiset
before and after installation, checks the published proof and runs the
cash-clock cases with the new indexes. The member-index law protects
ordering, both join keys, index coverage and nonblocking installation.
