# Tournament rebuy and table closure

## Incident and scope

On December 12, 2026, the hand gap monitor reported five tournament all-in
transitions above budget over 15 minutes ending at 15:15 Chicago. The alert
cleared on the following interval. The five intervals included 33.095 to
38.934 seconds beyond the intended display and rest. All five had a pending
rebuy on the source table when the manager requested a whole-table break
1.98 to 2.24 seconds after settlement. All five break records ended in
`withdrawn_before_manifest`. No player moved under those breaks. The next
deals came 33.824 to 34.172 seconds after the rebuy under new dealer custody.

The evidence comes from the read-only gap grader, hand history, knockout
candidates, break operations and hand permits. Across December 10 00:00 to
December 12 22:00 UTC, 90 of 95 withdrawals overlapped an open source bust
that later rebought. The other five requests preceded the end of an active hand.
Three saw new entrants after the request. Two followed a rebuy by less
than a quarter second. All five had a sealed hand and an authoritative
withdrawal receipt showing one to three seats missing. The gross gaps
ranged from 38.84 to 47.27 seconds. These are separate from the alert.

## Why it happened

Change #13071 made exact fits eligible for consolidation. The old simulation
removed a player at bust and exercised held destination chairs, but never
kept the source registration open. A zero-stack seat closes at settlement.
Its playing registration still counts for a break until the rebuy or
elimination. In the incident 36 seats looked movable into four tables of
nine while 37 registrations were still active. Once the source was parked,
the rebuy landed elsewhere and took the last chair. The move could not
begin. Recovery correctly waited out the 30-second capacity grace before
withdrawing the unstarted break and readmitting the dealer.

## Fix and regression checks

- TableBalancer checks source readiness both at selection and before
  distributing seats. It accounts for held chairs in both policies, short
  tables, final merges and earlier demand. A waiting table cannot displace
  another eligible source. The same chairs stay unavailable to ordinary moves.
- TournamentManager discards a fresh plan if its source reports a new bust
  during planning or lifecycle lookup. The hand number distinguishes
  consecutive busts by the same player. Duplicate reports for one hand
  still coalesce. Pending operations retain their original request IDs.
- The fill-policy and short-table tests reproduced nine failures before
  the fix. A separate consecutive-bust test caught a tenth stale decision
  after the first change. Tests cover 6, 8 and 9 seats, both board read
  paths, real rebalance planning and the elimination and rebuy outcomes.
  The source-ownership test supplies its destination board locally so a
  network failure cannot determine whether the first move begins in time.
- Capacity can change after a valid plan. For an isolated break planned
  by this manager, a complete board that cannot fit the source even after
  freeing all held and unfunded chairs triggers one immediate request for
  database proof of withdrawal. Only the database can approve. A refusal,
  ambiguous shortage, concurrent break or adopted operation retains normal
  recovery. Two more tests failed before this change. All ten tests in
  the capacity withdrawal suite passed afterward.
- The focused server run passed 360 tests in 19 files, including the hand
  timing, move ownership, recovery and stress suites. No schema, player
  data, schedules or monitoring thresholds changed.

## Release verification

The incident ran on c50264f7. The affected planner and manager matched
source base d59fde011. Use the protected PR checks and Backup certificate
for the selected engine. After the certified release, verify the serving
revision and compare graded bust gaps with the 250 ms budget. Join new
break requests to pending source candidates and check any withdrawal
against hand times. Legitimate post-request capacity changes still require
the existing database checks and recovery. A quiet interval alone cannot
verify a fix.
