# Every recovery event the engine writes is recorded (2026-12-24)

The engine writes nine recovery events. The table's CHECK admitted six, so three
were refused and their record lost: `prepared_hand_refused_and_redealt`,
`in_life_reserved_permit_resolved` and `horse_turn_resolved_without_decision`.
Two refusals were read at 02:54:51 UTC on December 24. The recoveries themselves
worked; only the evidence was missing.

Migration `20261224031828` admits all nine. No old row is checked again.

The same fault was fixed for one name in October, and its test pinned that name.
`tests/every-recovery-event-the-engine-writes-is-recorded.law.test.ts` now
compares every name in the engine with the latest CHECK.
