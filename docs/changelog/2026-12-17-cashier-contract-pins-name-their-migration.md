# Why the cashier contract broke, and what stops it happening again

**Why it broke.** `cashier-release-contract.sql` certifies production's cashier objects by name: two read policies,
seven triggers and 86 hash-pinned functions. It runs only after a client publication. Migration `20261215063240`
correctly rewrote the two read policies and did not touch the contract, and nothing before merge compared the two. The
contract then failed on every production run from the December 16 04:00 window until #13497, hiding every check after
it. The same gap had already been repaired by hand on October 21 and twice on November 15.

**Root cause.** The contract had no reader before merge. A migration author could change a pinned object and see every
required check pass.

**Hardening.** `tests/a-migration-that-changes-a-cashier-pin-names-itself-in-the-contract.law.test.ts` runs in Client
Unit Tests on every pull request. It reads what the contract pins and refuses any migration from December 2026 onward
that creates, alters or drops one of those objects unless the contract names that migration's version. Since November
every such migration but three already did this by convention; the law makes the convention a failing check. Older
files are installed history the contract already certifies on production.

**Not a monitor.** Nothing new runs on a schedule and nothing repairs anything. The post-deploy contract stays as the
production proof and is expected to find nothing.
