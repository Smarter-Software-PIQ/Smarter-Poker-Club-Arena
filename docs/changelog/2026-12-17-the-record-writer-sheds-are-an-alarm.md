# The Record Writer's Lost Hands Are An Alarm (2026-12-17)

**What broke.** The Horse decision-record writer (`server/src/services/HorseDecisionRecords.ts`) drops a hand's
record past its per-minute ceiling, past its open-write ceiling, while it rests after a failed write, and when a
write fails. Each was counted only in the `/health` tally (`horseDecisionRecords`), which nothing scrapes. On
December 16 the 100-a-minute ceiling (sized on the daily average, 31 a minute) shed about 4,470 hands between 8 and
10 PM Chicago (8 PM hour 65% kept, 9 PM hour 77%), and it was found two days later by reading the table by hand.
#13512 raised the ceiling to 300 from the measured busiest 60 seconds (229 hands).

**Why nothing caught it.** The tally had no reader (CLAUDE.md 10.86 rule 3): no metric, no rule, no incident.

**Hardening.** Every lost record goes through one function (`noteLost`) that moves the `/health` tally and the new
counter `poker_horse_decision_records_lost_total{cause}` together. The alert `HorseBrainDecisionRecordsLost`
(`infra/monitoring/alert-rules.yml`, group `horse-brain-phase15`) fires at 10 or more lost hands in 15 minutes for
any cause, held 5 minutes; it is classified `horse_policy_domain` (warning, opens an incident) by the existing
`HorseBrain%` row, so no classification migration is needed.

**Tests.** `server/src/services/HorseDecisionRecords.test.ts` (each kind of loss increments the counter by cause,
and the tally and the counter always agree); `tests/monitoring/horse-decision-records-lost.test.yml` (the December 16
shape fires, one quiet-hour failure does not).

**Reading it.** `per_minute`: the hands played exceed the ceiling; re-measure the busiest minute and raise it from the
measurement. `in_flight`: writes are not finishing (database latency). `resting` and `write_failed`: writes are
failing; read `/health` `horseDecisionRecords.lastError`. No decision, action or chip is affected.
