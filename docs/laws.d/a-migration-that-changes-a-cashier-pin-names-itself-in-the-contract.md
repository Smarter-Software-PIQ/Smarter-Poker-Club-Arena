# tests/a-migration-that-changes-a-cashier-pin-names-itself-in-the-contract.law.test.ts

A migration that redefines a policy, trigger or hash-pinned function certified by `scripts/verification-harness/cashier-release-contract.sql` must be named by version in that contract in the same pull request, so the post-deploy cashier check cannot go red on a correct database after publication.
