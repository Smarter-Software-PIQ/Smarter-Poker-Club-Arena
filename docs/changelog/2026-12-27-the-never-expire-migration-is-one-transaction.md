# 2026-12-27 - the promo never-expire migration installs in one transaction

`20261227002853_promo_chips_never_expire_and_terms_dec29.sql` (#14655, owner
direction 2026-12-26: promo chips never expire) was refused at install at
04:14 UTC with `migration_applier_claim_unrecorded`. Nothing applied, and the
two migrations merged after it (`20261227013435`, `20261227015921`) were held
by order. Every engine build from f0896faabf3 on carried a migration production
did not have, so the 01:00 cycle had to step down to d7df1f905410.

Why it broke: the file ran two transactions. Its UPDATE of every open grant
(16,719 rows) queues one deferred `ca_promo_grant_custody_conserved` event per
row, and `ALTER TABLE ... VALIDATE CONSTRAINT` refuses a table with pending
events, so the author committed and opened a second transaction. The applier
installs a file and its history row in one transaction guarded by a deferred
claim check; the file's own first COMMIT ran that check before the history row
existed. The pre-merge checks passed because the only claim-shape rule looked
for `SET CONSTRAINTS ALL IMMEDIATE`, the other way to fire it early.

Fix (the file had not installed, so its bytes are edited in place, as #14567 did):

- `20261227002853` adds `ca_promo_open_grants_never_expire` NOT VALID before
  the UPDATE (no pending events yet), in one transaction; every row the UPDATE
  writes is checked by it at once. Its live proof now asserts the rule exists
  and no open grant carries an expiry.
- New `20261227044853` validates the rule in its own transaction, installed
  after the first is recorded. Measured read-only: 16,725 rows through the
  open-expiry index, 237 ms; VALIDATE takes SHARE UPDATE EXCLUSIVE, which blocks
  neither reads nor writes.
- Commit-time cost measured read-only: the 16,720 deferred custody checks are two
  indexed lookups each, 0.81 s in total.

Hardening: `scripts/ci/migration-installer-claim-shape.mjs`, shared by the
applier and the merge check, now refuses a file whose install path runs more
than one COMMIT. Checked against every migration since 20261123: none other
does. The law test carries the incident's shape and the bytes that pass.
