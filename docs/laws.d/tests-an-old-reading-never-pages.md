# tests/monitoring/old-reading-never-pages.test.yml

A collector keeps its last numbers when a read fails, so a rule that reads one must also ask how old it is. On 2026-12-31 six tournament rules were given that guard; the Spin, replication, cron, settlement and money rules had the same fault. `server/src/services/tournamentsAreObservable.law.test.ts` derives every kept number from its collector and refuses a rule without the guard; this file and `infra/monitoring/spin-rules.test.yml` play each rule on a fresh reading, an old one, and one that goes old while it fires.
