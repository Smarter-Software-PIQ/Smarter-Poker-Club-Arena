# Tournament And Production-Check Work List: Handoff (2026-12-17)

Written 2026-12-17 about 4:50 PM Chicago (22:50 UTC) by the thread that took over the twelve-item list from the production hardening lane (`docs/handoff/2026-12-17-production-hardening-handoff.md`). Repository `Smarter-Software-PIQ/Smarter-Poker-Club-Arena`. Production Supabase `kuklfnapbkmacvwxktbh`. Times are Chicago unless marked UTC. Merge states are as read from the GitHub API when this file was written; re-read them before acting:

```bash
R=Smarter-Software-PIQ/Smarter-Poker-Club-Arena
for n in 13538 13544 13547 13551 13557 13559 13562 13564 13566 13607 13611 13612 13613 13614 13615 13616 13617 13619; do
  gh api repos/$R/pulls/$n --jq '"\(.number) merged=\(.merged) \(.state) \(.mergeable_state) auto=\(.auto_merge!=null) \(.head.ref)"'
done
```

## 1. The Twelve Items

| # | Item | Where it stands | Evidence |
| --- | --- | --- | --- |
| 1 | Three failing production checks (tournament watch tab panel on phones, mobile View Game, club channel) | Done. Tab panel floor and channel proof merged earlier (#13518). View Game now picks a live table from the lobby instead of a hard-coded fixture (#13608). | Client browser verification green after #13608; club channel lifecycle green in run 50136677814; tournament watch spec passes in sweep shard 4 |
| 2 | Record the 18 unrecorded migrations, lock down direct applies, fix the rehearsal script | Recording and cloud rehearsal merged (#13528). Lockdown: #13607 (migration `20261217153456_manual_ddl_is_refused_outside_the_protected_route.sql`, three event triggers `ca_manual_ddl_refused`, `_drops`, `_concurrent`). | See section 3 |
| 3 | Lint rule and sweep for the cached-value pattern | Done (#13514) | |
| 4 | Short proofs on every publish; source files mapped to production tests | Done (#13525, #13529, #13531), plus the desktop live table layout proof (#13596) | |
| 5 | Production suite in uncancellable shards; tests bring their own fixtures | Done (#13541, four sweep shards). Cancelled lanes in post-deploy runs are by design: a newer pending job replaces an older pending one (runner 0, zero steps) and the job that runs re-targets build-info, so it covers every commit it replaced (comments near line 1155 of `.github/workflows/post-deploy-e2e.yml`). | Run 50160277821: all four shards passed |
| 6 | Multi-day go-live | See section 4 | |
| 7 | Payout depth 12.5% vs 15% | Settled at 15% (Dan's Oct 29 order), one written source (#13520) and an owner rule entry `mtt-paid-depth-is-fifteen-percent` (#13610) | |
| 8 | Multi-flight tournaments | Step 1 merged (#13543), cancel chain proof merged (#13577). Remaining stack in section 5. All switched off behind capabilities. | |
| 9 | Failed production checks in the daily email | #13538 (see section 6) | |
| 10 | Fresh PLO5 engine certification | #13619 adds `scripts/ops/plo5-engine-certification.mjs`. Production window 2026-12-17 01:00 to 22:15 UTC reached 18 of the 50 river decisions it needs, so the verdict is INCONCLUSIVE until the sample fills. Re-run: `node scripts/ops/plo5-engine-certification.mjs` (read-only). | |
| 11 | One written source for owner rules, trimmed agent instructions, branch claims | Owner rules registry merged (#13610: `docs/owner-rules.d/*.json`, 70 entries, law `tests/every-owner-rule-has-one-written-source.law.test.ts`). CLAUDE.md trim #13617 (2043 to 2009 lines; moved passages in `docs/history/2026-12-17-claude-md-moved-sections.md`). Branch claims #13615 (`scripts/agents/claim-branch.mjs`, branch `agent-claims`, `.husky/pre-push` warning, `docs/BRANCH-CLAIMS.md`). | The probe branch `agent-claims-probe` is empty and stray; the proxy refuses ref deletes (403). Delete it from the GitHub UI or with a token that may delete refs. |
| 12 | Physical-phone sharing test, Mac local folders check, cleanup and handoff | Phone and Mac checks need the physical devices; no session here can reach them. Cleanup: superseded PRs closed (#13515, #13517, #13526, #13532, #13536, #13550). This file is the handoff. | |

## 2. Merged In This Pass

#13596 desktop live table layout proof; #13606 CSS Beat lobby fixtures ship their art as files, plus a daily main run (fixes WebKit shard 9 timeouts and the gap where main never ran CSS Beat); #13608 View Game picks from the live lobby; #13610 owner rules registry. Earlier today by the previous lane: #13514, #13518, #13520, #13522, #13525, #13528, #13529, #13531, #13539, #13541, #13543, #13565, #13577.

## 3. Direct-Apply Lockdown (#13607)

- What it does: three event triggers refuse any non-temporary DDL from a postgres session that is not the claimed migration applier (`scripts/ci/apply-recorded-migration.mjs`), the window installer, the management API migration route, or a recorded break-glass override (`SET LOCAL ca.break_window_migration_override = '<why>'`, written to `public.ca_break_window_migration_overrides`). The install proves its own refusal live inside its transaction.
- Why it first went red: the window rehearsal installs every file into a throwaway copy as plain psql with no claim. Once the guard installed on the copy, plpgsql_check's own scaffolding (`CREATE SCHEMA supabase_migrations`) was refused for who sent it.
- Root-cause fix (commit 6d19e9042): after every file the rehearsal installs, it disables, as the copy's superuser, every event trigger in the one `NOT_REHEARSED` list in `scripts/ci/migration-guards-before-merge.mjs` and names each one (`disarmSessionGuardsSQL` in `scripts/ci/window-queue-rehearsal.mjs`, `disarm_session_guards` in `scripts/ci/rehearse-window-queue.sh`). Law: `tests/a-window-migration-installs-against-production-before-it-merges.law.test.ts`. Native proof of the guard: `scripts/ci/test-manual-ddl-is-refused-postgres.py`.
- After merge, confirm on production:

```sql
SELECT version FROM supabase_migrations.schema_migrations WHERE version = '20261217153456';
SELECT evtname, evtenabled FROM pg_event_trigger WHERE evtname LIKE 'ca_manual_ddl_refused%';
```

## 4. Multi-Day (Item 6)

| Step | PR | State at writing |
| --- | --- | --- |
| Serving engine has the Dec 16 stage-safety change | none needed | Confirmed: serving engine 4c50e537 (#13585, booted 22:00:24 UTC) contains da9619c3 (#13482) |
| A sealed multi-day event never becomes a restart series | #13613 (`20261217152718`, daily window) | main merged in (55adc7722). Its first run failed accounting shard 10 on `server/src/lightning/LightningEvictionEndToEndPg17.test.ts` case (d); the branch changes no engine code, so the re-run on 55adc7722 decides between a flake and a main regression |
| A Day 2 table is born of its stage resume | #13544 (`20261217165246`, daily window) | probe law fixed (195ab7801): both patched row triggers carry `@probe-exempt` lines naming the funded rehearsal that fires them |
| A guarantee overlay is journaled once | #13551 (`20261217171731`) | in CI |
| A resumed event settles real funded entries | #13612 (rehearsal `scripts/dev/rehearsals/20261217213000_a_resumed_multi_day_event_settles_with_funded_entries.verify.sql`) | Passing run 50167594677 with #13544 and #13551: pool 1,000.00, overlay 460.00 journaled once, 60,000 chips bagged and reseated, money identical across the break, winner paid 1,000.00, rake 60.00, escrow exactly zero. Contrast run 50168996537 without them failed. `MULTI-DAY-GO-LIVE.md` now carries both run ids (a69aebdc7). |
| Staged-create harness wired | #13614 (`tests/unit/stagedCreateHarnessCoversTheMultiDayBadge.test.ts`, 22 badge cases) | Merged 4:52 PM |
| A refused bag is held as a durable blocked stage | #13611 (`20261217215729`) | Fixed a real install hazard (99cb28855): production installed the multi-flight vocabulary (`20261217164610`) at about 17:00 UTC, and this file pinned only the single-flight CHECKs, so the 04:00 window would have refused it. It now accepts either exact preimage, refuses a mixed one (`MULTI_DAY_STAGE_VOCABULARY_MIXED`) and keeps every flight state and kind while adding blocked and unblocked. The multi-flight harness now installs it after the flight vocabulary, production's order (`run_blocked_over_flights`). It also declares `fn_record_stage_block`, `fn_reopen_blocked_stage` and `fn_operator_stage_attention` in `scripts/ci/schema-manifest.d/a-refused-stage-bag-is-a-durable-blocked-stage.json` (d733c96d1), because #13616 calls the last one and its phantom-reference check failed while no file declared it. |
| A held stage shows "Needs Attention / Day N Is Held" | #13616 (engine plus client `StageAttentionNotice`) | Auto-merge deliberately not armed: CLAUDE.md requires Dan to see before and after screenshots of a design change before it ships. Its TypeScript and repository check fails only on the phantom `fn_operator_stage_attention`; after #13611 merges, run update-branch on #13616 and the check reads the new fragment |
| Horse-heavy pilot, then switch on | not started | Runs only after the four migrations above are installed at the 04:00 window; the go-live sequence is `docs/handoffs/club-arena-product-completion/MULTI-DAY-GO-LIVE.md`. `fn_capability_available('tournament.multi_day.single_flight')` stays false until then |

## 5. Multi-Flight Stack (Item 8)

| PR | Branch -> base | State at writing |
| --- | --- | --- |
| #13547 seal, continuation, single-flight fence (step 2) | `lane-flights-seal` -> main | main merged in (5c178e290); the seal's tournament lock annotated for the hot-row lock guard (82ba1babe), auto-merge on |
| #13557 flight start, bag, merge (step 4) | `lane-flights-lifecycle` -> `lane-flights-seal` | all seven flight transition locks annotated (6349db828); the guard set passes on the whole stack merged with main; waits for #13547, then retarget to main, update-branch, arm auto-merge |
| #13559 later-flight door, guarantee waits for last flight (steps 3, 5) | `lane-flights-door` -> `lane-flights-lifecycle` | same, after #13557 |
| #13562 early bag, per-flight limits, add-on and ticket doors | `lane-flights-gaps` -> `lane-flights-door` | same, after #13559 |
| #13564 staged creation seals a flight plan | `lane-flights-create` -> `lane-flights-gaps` | same, after #13562 |
| #13566 client: Day 1 flights on the create form | `lane-flights-client` -> main | auto-merge on. CSS Beat general shard 9 failed on one WebKit post-it scene (small desktop, 9-max: eight opponent portraits never got their art scale within 20 s, both attempts). The PR touches only the create form, schedule utilities and refusal text, none of which the table scene loads, and the same shard passed on #13588 and #13604. Re-run the failed jobs once the run finishes: `gh api -X POST repos/$R/actions/runs/50172683180/rerun-failed-jobs`. If it fails again, the post-it scene owns it, not this PR |

With `delete_branch_on_merge` on, GitHub retargets a child to main when its base merges. Then:

```bash
gh api -X PUT repos/$R/pulls/<n>/update-branch
gh api -X PUT repos/$R/pulls/<n>/ccr/auto_merge -f merge_method=squash
```

## 6. Daily Email (Item 9, #13538)

- Migration `supabase/migrations/20261217154650_production_check_outcomes_reach_the_daily_digest.sql` creates `ca_production_check_outcomes`, and patches `fn_sp_digest_attention(date,jsonb)` in place (md5 pin `ec58f4cd087f4f8eea5fe3b015dfd9df`) to prepend `fn_sp_digest_failed_production_checks(p_day)`.
- The verdict recorder `scripts/ci/record-post-deploy-verdict.mjs` writes each run's outcomes; the `record-production-check-outcomes` job needs every other post-deploy job (including `desktop-table-layout-proof` and `production-e2e-sweep-shard`).
- Fix in this pass (4fed8fd90): the install now asserts the rewritten function still carries `max_degraded_run`, which the horse fleet law requires of every rewrite.
- Not verifiable from here: "Real Player Signups" is rendered first under Needs Your Attention by World Hub's `/api/cron/daily-digest` (7:00 AM). The World Hub repository was not reachable from this session, so check on the first email after merge that Real Player Signups is still the first line and Failed Production Checks follows it.

## 7. Open Follow-Ups

1. Watch every PR in the table at the top until merged. For a client change, success means the merge, a successful Publish Club Arena run and the exact SHA in `https://smarter.poker/hub/club-arena/build-info.json`.
2. After the 04:00 window: confirm `20261217152718`, `20261217165246`, `20261217171731`, `20261217215729`, `20261217154650` and `20261217153456` in `supabase_migrations.schema_migrations`.
3. #13616 waits on Dan's design look.
4. PLO5: re-run the certification when the post-cutover sample reaches 50 river decisions.
5. Phone sharing and Mac folder checks: need the devices.
6. Delete the empty `agent-claims-probe` branch.
7. Production's `supabase_migrations.schema_migrations` holds a row whose version is the literal `manual` (seen 22:45 UTC). Not from this lane; the migration-drift lane should name its source.

## 8. Merge Gates To Expect

- Every PR that adds a migration waits for the migration merge window (status context `Migration merge window`): migrations merge 10 to 27 minutes after an engine cycle or 4:15 to 4:27 AM. On 2026-12-17 the next window read 7:10 PM. Auto-merge is armed, so they merge on their own when the window opens and checks are green. Do not force the window open.
- Window migrations (`@install-window: daily-maintenance`: #13544, #13613) install at the 04:00 window after merge; ordinary ones install through Apply Merged Migration right after merge.

## 9. Rules That Bind This Work

Root-cause fixes only, then hardening (law tests, guards). Migrations only through `node scripts/new-migration.mjs` and the protected route. Never `vercel deploy`. No change that costs money. Never close or switch off a cash game without Dan. Diamond Arena stays closed. Do not raise Sit & Go or Spin volume. Sentry stays removed. No texts. Times to Dan in Chicago time.
