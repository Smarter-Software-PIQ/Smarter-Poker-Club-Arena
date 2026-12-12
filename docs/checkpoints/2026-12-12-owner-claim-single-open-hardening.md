# Owner Wallet Claims Single-Open Hardening: Audit, Fixes And Close-Out

Owner direction, Dan, December 12, 2026: diagnose why Donkey (`16c2d21e-393e-456f-8072-cabd7ee371d6`, Kings Club `a41434bb-8d0c-400a-8f0d-e8b3d65afed4`) showed `186.32` weekly profit while his wallet held `115.96`, hard-code root-cause fixes without patches or watchers, verify every fix at its owning source, document why and how each broke, and harden every failure class so it cannot regress.

## Scope, Delivery Classification And Policy Receipt

- **Delivery class:** Database + Club Arena client (`supabase/migrations/**`, `src/**`, `tests/**`, `scripts/verification-harness/**`, `docs/**`). Zero `server/**` callers or changes (`git grep owner_wallet_claim server/` = 0 matches). Non-engine delivery: push, review, merge, install migration, publish client, and verify live immediately without waiting for an engine cutover window.
- **Canonical policy receipt (re-read on resumption):** `node /Users/smarter.poker/Documents/agent-policy.mjs read` at `2026-12-12T06:29:05.543Z` -> `policyVersion: "2.9"`, `manifestSHA256: "67e3aa330dfdfca7c185175488d9f75ee87867aed1b6ea57765d2348aa1845e6"` (`OWNER-POLICY.md` `f5633d1b...`, `OPERATING-LAW.md` `a8bc3c04...`, `HARDENING.md` `d5fc451c...`, `REFERENCE-INDEX.md` `c418ca81...`).
- **Checkout & branch:** `/Volumes/SmarterWork/agent-work/extreme-capacity/owner-claim-single-open-f35e67b5/wt` on `fix/owner-claim-single-open-per-wallet`, rebased cleanly onto `origin/main` `bd77e7394a5de4b39f3ad5cb5c7f574fcef1f897` (preserving 100% of PR `#13269` hardening).
- **Exclusions:** No manual hot fixes, no watchers/crons/repair loops, no changes to engine binaries or unrelated Cashier flows. Follow-up Directive #2 (verifying 100% of Donkey's received chips are marked promo with full 4x principal and 2x profit play-through) executes after this delivery is deployed and live-verified.

## What Was Measured (Production Incident)

- Between `2026-12-12T00:52:18Z` and `2026-12-12T00:55:59Z`, club owner KingFish (`47965354-0e56-43ef-931c-ddaab82af765`) retried Claim Back on Donkey's `player_wallet` six times (`12.79` + five retries of `25.58` = `140.69`).
- Every retry passed `fn_owner_wallet_claim_back` with a fresh `op_id`, collected `0` immediately because Donkey's wallet was promo-locked/empty, and silently inserted a new open row into `smarter_private.owner_wallet_claims`.
- In the Cashier UI, `OwnerWalletClaims` stayed collapsed and unfetched until clicked, no Cashier blocked submitting another claim on a wallet with an active open claim, partially collected claims closed the modal immediately, and `UnionWalletModal` omitted `OwnerWalletClaims` from its pull sheet.
- When `#13247` (`20261212010840`) unblocked `pg_cron` job 608 and Donkey stood up from the table at `05:08:18Z` with `256.65`, job 608 drained all six stacked claims (`12.79 + 5 * 25.58 = 140.69`) between `05:09:00Z` and `05:14:00Z`, dropping his wallet from `256.65` to `115.96`.
- Live production readback prior to migration confirmed `0` remaining duplicate open claims in `smarter_private.owner_wallet_claims` and exact `fn_owner_wallet_claim_back` pre-image MD5 `df9628a3bbaed05a9d362930f0b33e8d`.

## Fixes (Owning Source, Fails Before, Passes After)

1. **Database allowed unlimited stacked open owner claims on the same wallet.**
   - **Owner:** `smarter_private.owner_wallet_claims` and `public.fn_owner_wallet_claim_back(uuid,uuid,numeric,text,text,text,uuid,uuid,uuid)` in `supabase/migrations/20261212061157_owner_wallet_claim_single_open_per_wallet.sql`.
   - **Fix:** Added partial unique index `smarter_private.owner_claims_one_open_per_wallet` on `(club_id, holder_id, source_wallet) WHERE collected < requested AND cancelled_at IS NULL`. Updated `fn_owner_wallet_claim_back` to check exact `op_id` replay via `fn_cashier_exact_intent_begin` first, serialize per-wallet via `pg_advisory_xact_lock`, inspect any existing open row `FOR UPDATE`, check `owner_claim_authorized` before entering the orphan-cleanup path, and only inside orphan cleanup acquire `collect_owner_wallet_claim`'s exact canonical lock order (`agent-agreement` -> `cashier-hierarchy` -> ordered `unions`/`union_clubs FOR SHARE` -> `union_wallets FOR UPDATE` -> `clubs FOR UPDATE`) and re-verify both caller and prior-actor authority before auto-cancelling orphaned claims. Refuses a distinct active open claim fail-closed with `code: 'open_claim_exists'` (scoping `existing_op_id` and amounts strictly to `existing_open.actor_id = actor` and naming dual club+union cross-scope ownership), and catches `unique_violation` on `owner_claims_one_open_per_wallet`. Preserved 2FA guard (Statement #1), live-session guard (Statement #2), and exact `REVOKE ALL FROM PUBLIC, anon, service_role; GRANT EXECUTE TO authenticated` ACLs.
   - **Fails before / passes after:** `tests/sql/owner-wallet-claim-single-open-per-wallet/run.sh` on real local PostgreSQL 17 reproduces Donkey's 6-claim stack (`140.69` drained, `256.65 -> 115.96`) against the pre-fix function, verifies the migration refuses install when duplicates exist, installs `20261212061157` cleanly (pre-image `df9628a3bbaed05a9d362930f0b33e8d`, post-image `a3ca38400f9fef7c3675ff95086a20be`, 2FA-stripped `5aafbe8b5b8ce727e63aad99dcbd8237`), and proves all post-fix invariants (replay, refusal, index `23505`, cross-actor privacy, dual-scope guidance, cross-wallet isolation, cancel/reopen, settle/reopen, club + union orphan transfer with non-zero balance collection and real canonical locks, 2FA, live session, ACL).
2. **`OwnerWalletClaims` hid active claims until manually expanded.**
   - **Owner:** `src/components/wallet/OwnerWalletClaims.tsx` and `src/services/ownerWalletClaim.ts`.
   - **Fix:** Fetches open claims on mount (without waiting for `expanded === true`), displays active count and exact remaining total on the toggle button (`Pending And Recent Claims (N Active · X Remaining)`), auto-expands and highlights (`Active Claim On Selected Wallet`, `data-active-for-selected="true"`) when the selected wallet has an active claim, surfaces `promo_locks_released`, and reports open claims upward via `onOpenClaimsChange`, while preserving 100% of `#13269`'s `reportError`, `scopeKey`/`scopeRef`/`loadSeqRef`, `isPositiveClaimAmount`, and `prevAutoExpandKeyRef` single-fetch guards.
   - **Fails before / passes after:** Verified by `tests/unit/ownerWalletClaimsHardening.test.tsx`, `tests/unit/owner-wallet-claim-receipts.test.ts`, `tests/cashier-c2-wallet-modal.test.tsx`, `tests/unit/cashier-trade-launch-audit.test.tsx`, and `tests/union-wallet-modal.test.tsx`.
3. **All three Cashiers allowed blind repeat claim submissions, closed on partial collection, and lacked shortfall confirmation.**
   - **Owner:** `src/components/wallet/WalletCashierModal.tsx`, `src/pages/CashierTradePage.tsx`, and `src/components/union/UnionWalletModal.tsx`.
   - **Fix:** All three Cashiers block duplicate submission when `activeOpenClaim` exists on the selected wallet with an inline `role="alert"` message, handle server `open_claim_exists` race refusals by auto-expanding `OwnerWalletClaims`, keep dialogs open with `OwnerWalletClaims` expanded whenever `hasOutstanding` is true (both queued-only and partially collected claims), and require an explicit two-step confirmation when requesting more than currently available. `UnionWalletModal` also mounts `OwnerWalletClaims` directly on its pull sheet (previously ledger-only) while preserving `#13269`'s `useIsMounted()` and `isCurrentSend()` guards.
   - **Fails before / passes after:** Verified across all three Cashier test suites (276 tests across 8 suites passing).

## Exhaustive Caller And Writer Audit

- **Database writers of `smarter_private.owner_wallet_claims`:** `git grep -n "owner_wallet_claims" supabase/migrations/` confirms `public.fn_owner_wallet_claim_back` is the sole `INSERT` writer; `fn_cancel_owner_wallet_claim` and `fn_settle_owner_wallet_claims` only update existing rows.
- **Engine (`server/`):** `git grep -n "owner_wallet_claim" server/` = 0 matches.
- **Client callers of `fn_owner_wallet_claim_back`:** `git grep -n "fn_owner_wallet_claim_back" src/` confirms exactly three UI callers (`WalletCashierModal.tsx`, `CashierTradePage.tsx`, `UnionWalletModal.tsx`), all updated and tested.

## Why And How Each Broke

- **Mechanism:** `20261206045003_owner_wallet_claims_follow_club_and_union_money.sql` (`#12783` / `#12787`) designed `owner_wallet_claims` with FIFO queuing (`ORDER BY opened_at`) under the assumption that owners might want multiple queued claims per wallet, with no uniqueness constraint on open rows per `(club_id, holder_id, source_wallet)`. When `#13247` repaired `fn_settle_owner_wallet_claims` and added warning banners for `0`-collected claims, duplicate open rows could still be inserted by retrying with a fresh `op_id`.
- **Missing UI guard:** `OwnerWalletClaims` was gated on `if (!expanded) return;`, so operators opening any Cashier saw no active claim badge or warning before submitting again. `UnionWalletModal` only mounted `OwnerWalletClaims` on its Ledger tab, and all three Cashiers closed the modal on partially collected claims (`collected > 0 && outstanding > 0`) without showing the remaining queued balance.

## Permanent Class Hardening

- **Database structural constraint:** Partial unique index `smarter_private.owner_claims_one_open_per_wallet` prevents duplicate open rows per `(club_id, holder_id, source_wallet)` even under direct SQL or concurrent races; `fn_owner_wallet_claim_back` enforces serialized lock order and fails closed on `open_claim_exists`.
- **Release contract & SQL qualification:** Updated `scripts/verification-harness/cashier-release-contract.sql` (pins unique index + exact 2FA-stripped post-image MD5 `5aafbe8b5b8ce727e63aad99dcbd8237`) and `tests/sql/owner-wallet-claims-qualification.sql` (asserts duplicate open refusal + reopening after settle). Added reproducible native PG17 proof `tests/sql/owner-wallet-claim-single-open-per-wallet/run.sh`.
- **Law & registry:** Added `tests/owner-wallet-claim-single-open-per-wallet.law.test.ts` and registered it in `docs/laws.d/owner-wallet-claim-single-open-per-wallet.md` so any future migration altering `fn_owner_wallet_claim_back`, dropping the unique index, inverting orphan-cleanup lock order, or removing Cashier duplicate-claim guards fails CI before merge.

## Local Precheck Evidence (Exact Candidate)

- `node scripts/ci/execution-preview.mjs --working-tree` -> Components: `client, database, documentation, verification`.
- Static guards (`check-migration-preimage-collisions`, `check-new-migration-version-collisions`, `check-added-club-fk-indexes`, `check-migration-hot-row-locks`, `check-ui-text`, `check-title-case`, `check-painted-text-case`, `check-nav-title-case`, `report-source-grep-tests --ratchet`) -> ALL PASS.
- `bash tests/sql/owner-wallet-claim-single-open-per-wallet/run.sh` (local PostgreSQL 17) -> ALL 4 STAGES / 11 POST-FIX INVARIANTS PASS.
- `vitest run` on affected & `#13269` hardening suites (`ownerWalletClaimsHardening`, `union-wallet-modal`, `cashier-trade-launch-audit`, `cashier-c2-wallet-modal`, `owner-wallet-claim-receipts`, `owner-wallet-claim-single-open-per-wallet.law`, `cashier-dialogs-launch-audit.law`, `aMigrationFitsTheInstallBudget`) -> 8/8 files, 276/276 tests PASS.
- Unchanged migration/law suites (`owner-wallet-claim-settlement-survives-session-gate`, `staff-actions-ask-for-the-second-factor`, `every-money-and-role-door-asks-for-a-live-session`, `a-migration-proves-its-functions-before-commit`, `a-patched-function-declares-its-post-image`, `newMigrationsSecurityDefinerAndFkIndex`, `aMergedMigrationIsInstallable`, `law-registry`) -> ALL PASS on identical migration/law inputs.
- Prettier + ESLint on all touched TypeScript/Markdown files -> 0 errors.
- `tsc --noEmit`, `tsc -p tsconfig.node.json --noEmit`, and `vite build` (`✓ built in 28.90s`) -> ALL PASS.

## Remaining Hosted & Live Verification

1. Commit with `Agent-Session: f35e67b5-dc8f-4c5a-8342-9a68c9dda1e9` trailer and run commit-diff guards (`check-definer-authorization`, `check-unqualified-writes`, `check-money-trigger-declared`, `check-no-new-band-aids`) against `origin/main`.
2. Push via `bash scripts/agent-push.sh`, open PR (`Lane: money-and-accounting` + `## Security review:`), obtain independent security review (`ACCEPT <head-sha> - session <reviewer-id>`), pass all required CI checks, and complete protected squash merge.
3. Verify `Apply Merged Migration` installs `20261212061157` live in Supabase (`kuklfnapbkmacvwxktbh`) with exact readback (`schema_migrations`, valid unique index `owner_claims_one_open_per_wallet`, `fn_owner_wallet_claim_back` MD5 `a3ca38400f9fef7c3675ff95086a20be`, exact ACLs).
4. Verify `Publish Club Arena` serves our merged commit (or descendant) on both `https://ca-static.smarter.poker/build-info.json` and `https://smarter.poker/hub/club-arena/build-info.json`.
5. Execute Directive #2: verify 100% of Donkey's received chips are marked promo with full 4x principal and 2x profit play-through via canonical promo functions and live readback.
