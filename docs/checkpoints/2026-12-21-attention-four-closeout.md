# Task Checkpoint - 2026-12-21 Daily Digest "Needs Your Attention (4)" Root-Cause Fixes & Hardening

- **Owner / Session**: Antigravity conversation `2fdc3b56-c368-4b52-8624-459ae7b1ba03`
- **Authorization**: Direct owner request on 2026-12-21 to hard-code fix all four `Needs Your Attention (4)` items at their root cause, sweep and fix all similar sibling defects, verify live in production, and harden each against regression.
- **Policy Reading Receipt**:
  - `policyVersion`: `2.9`
  - `manifestSHA256`: `67e3aa330dfdfca7c185175488d9f75ee87867aed1b6ea57765d2348aa1845e6`
  - `OWNER-POLICY.md` (`/Users/smarter.poker/Documents/AGENTS.md`): `f5633d1b9e2b3d3ad7f30dea9e89691ec3044e05ff68471e7d9d8de36e079256`
  - `OPERATING-LAW.md` (`/Users/smarter.poker/Documents/AGENT-OPERATING-LAW.md`): `a8bc3c04dce3354ebdd51a89c0b7d715af3344edcc794d33f6b3ad64506961d5`
  - `HARDENING.md` (`/Users/smarter.poker/Documents/AGENT-HARDENING-STANDARD.md`): `d5fc451ce5caf6d6b5e64597a13883e1246581678fe53c962339d0a66136993e`
  - `REFERENCE-INDEX.md` (`/Users/smarter.poker/Documents/AGENT-REFERENCE-INDEX.md`): `c418ca81f8af9ee867605c9ae9966f9a86fcad072e6a4fd79eeba9ee7bc7e4f0`
  - Emitted & read in full at `2026-12-21T13:52:09.016Z` (and re-read on resumption at `2026-12-21T14:25:19.341Z`) alongside repository `AGENTS.md`, `PUBLISHING.md`, and `AGENT-PLAYBOOK.md`.
- **Storage Verification**:
  - SSD2 work root: `/Volumes/SmarterWork/agent-work/extreme-capacity/agy-attention4-20261221`
  - SSD2 archive root: `/Volumes/SmarterArchives/agent-evidence/extreme-archive/agy-attention4-20261221`
- **Owned Worktrees & Delivery Classification** (all non-engine; zero `server/**` changes; no engine cutover dependency):
  1. **Club Arena Client & Post-Deploy Verification (`ca-client`)**:
     - Branch: `agent/agy-2fdc3b56/fix/client-errors-and-verification-20261221` (base `4cbbab648ea`)
     - Delivery route: Protected squash merge -> `publish-club-arena.yml` -> Hetzner static publish (`ca-static.smarter.poker/build-info.json` + `smarter.poker/hub/club-arena/build-info.json`) -> `post-deploy-e2e.yml` & `desktop-table-layout-proof`.
  2. **Club Arena Database & Digest Proof (`ca-db`)**:
     - Branch: `agent/agy-2fdc3b56/fix/digest-attention-db-root-causes-20261221` (base `4cbbab648ea`)
     - Migration: `supabase/migrations/20261221140208_attention_four_orphaned_checks_digest_proof_and_test_week_winddown.sql`
     - Delivery route: Protected squash merge -> `Dispatch Merged Migrations` -> `Apply Merged Migration` -> `-- @live-proof:` + live Supabase readback.
  3. **World Hub Cross-Repo Orphaned-Check Law (`wh`)**:
     - Branch: `agent/agy-2fdc3b56/fix/digest-room-health-and-rpc-law-20261221` (base `f069b03f901`)
     - Delivery route: Protected squash merge -> Vercel `hub-vanguard` READY -> `https://smarter.poker/api/health`.
- **Acceptance Checklist**:
  - [x] Authoritative root-cause source fixes authored across all 4 digest attention items + sibling sweep (zero patches, zero hotfixes, zero new watchers/crons).
  - [x] Fail-before / pass-after regression laws and disposable PostgreSQL 17 execution proof authored.
  - [ ] Local prechecks green across all 3 worktrees.
  - [ ] All 3 PRs pushed, required CI green, and protected squash-merged.
  - [ ] Live client build SHA, migration installation, resolved drift `6d2f6169`, closed Commander test-week rooms (`1996`, `3710`), live digest status, and desktop table layout proof verified in production.
