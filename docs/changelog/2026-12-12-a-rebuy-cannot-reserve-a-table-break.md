# A pending rebuy keeps its table dealing

## Evidence and cause

On December 12 the 15:16 Chicago hand-delay incident (f7bb1e7e) covered five
tournament hands on two tables. All five settled. Each knockout was still
undecided when the manager requested a whole-table break. Each player bought
back in at another table. All five break records ended in
`withdrawn_before_manifest`. The source resumed 33.824 to 34.172 seconds after
the purchase resolved. The 15:21 clear meant a healthier sample on the same
engine build. It did not establish a repair.

The December 10 fill policy (#13071) made an exact fit sufficient for more
events. The capacity calculation excluded held chairs on destinations but
discarded the source's reservations along with the table. A bust removes
the physical seat first. Its registration still owns the chair. The move
requires the full roster, so the dealer stopped for a break it could not
begin. A rebuy could take the last destination chair. The existing
30-second withdrawal grace then ran before readmission. The older policy
shared the source error and also counted reserved destinations as free.

The planner now rejects sources with a held chair under both policies and
subtracts held seats from both capacity checks. The manager discards fresh
proposals invalidated by a new bust at the source, including during its
asynchronous table read. A different table can still make progress. An unknown previous request retains its original identity.
The existing rebuy, re-entry and elimination paths supply the next decision.
Payment, movement custody and the detector budgets are unchanged.

## A break request can outlive the hand

From November 29 through the December 12 review, 114 of 121 withdrawn
requests overlapped a pending rebuy at the source, across 48 tournaments.
There were 25 before #13071 and 89 afterward. These counts establish that
the defect predates that policy. They do not measure a rate. The 159
associated rebuy decisions matched 159 distinct receipts, ledger entries
and wallet transaction references by tournament, participant, operation
and a five-second window on either side of resolution.

All seven other requests preceded the end of a hand on the source table.
A valid proposal can lose its destination seats while that hand finishes.
The old manager began its 30-second wait
when it first observed that shortage, even after a long hand.

The integrated engine fix in #13308 handles a proven loss of funded capacity
more precisely than changing the clock for every park. For a single plan
that fit in the current manager, the manager asks the database once for
immediate withdrawal if the players cannot fit even after all temporary
reservations clear. A refusal leaves the dealer parked. Temporary shortages,
adopted operations, overlapping breaks and stopped-dealer recovery retain
their full grace. Withdrawal still requires exact custody, no manifest and
a database finding of insufficient capacity. This revision keeps that engine
implementation and adds regression cases for successive held seats and
replanning after the rebuy resolves.

## Why the money summary included a delay

The shared financial and drift feeds both defaulted to money integrity at
priority 400. The watch had no earlier class rule. The December 10 daily
summary (#13047) trusted that class, and the diagnostic runbook required it.
The missing check was agreement between this specific detector, its class
and its runbook. The migration classifies the exact normalized name as a
critical table liveness incident and changes the matching runbook selector in
the same transaction. Existing evidence stays intact.

## Regression coverage

The manager tests cover registration-only chairs, accepted and cleared offers,
stale reads and lost replies. Simulations retain the room's seating policies.
A sweep test now supplies its empty wake inbox explicitly so network latency
cannot consume its work budget. The PostgreSQL proof exercises fresh and
resolved signals, both mirrored feeds, both classifier signatures, exact underscore matching, replay,
the owner predicate and the diagnostic runbook. It keeps real ledger and
post-commit alerts in the money class.

After release, check the installed classifier and runbook together, identify
the engine actually dealing hands, and compare fresh knockout, park, funding
and next-hand records. A quiet window alone cannot establish that this
sequence was exercised.
