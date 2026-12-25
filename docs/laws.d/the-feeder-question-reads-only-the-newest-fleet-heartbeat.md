# tests/the-feeder-question-reads-only-the-newest-fleet-heartbeat.law.test.ts

fn_cash_hourly_feeder_admissible takes the newest fleet heartbeat first and tests its age after, so a break that leaves no recent beat never makes it read the whole table; a cash pass lost just after a break raises ClusterPassLostAfterBreak.
