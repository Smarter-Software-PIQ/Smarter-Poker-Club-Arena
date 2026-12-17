# Production Hardening Programme: Session Handoff (2026-12-17)

Written 2026-12-17 about 09:40 Chicago (15:40 UTC) by the platform-operations lane. Repository: `Smarter-Software-PIQ/Smarter-Poker-Club-Arena`. Production Supabase: `kuklfnapbkmacvwxktbh`. Times below are UTC unless marked Chicago. Merge states are as read from the GitHub API at the time of writing; re-read before acting.

## 1. Merged Since December 16

| PR | Merged (UTC) | Branch | What |
| --- | --- | --- | --- |
| #13474 | 2026-12-16 22:12 | feat/mtt-event-art-dec16 | MTT artwork, player registration, weekly schedules and branding controls |
| #13482 | 2026-12-16 22:12 | fix/mtt-stage-safety-01a27fda | Protect accepted tournament days, chip evidence and creator receipt recovery |
| #13491 | 2026-12-16 23:18 | test/mtt-precise-payouts-01a27fda | Exact recorded prizes on the live Rewards tab |
| #13493 | 2026-12-17 00:46 | feat/mtt-art-footer-01a27fda | Tournament controls inside the full illustrated card |
| #13495 | 2026-12-17 01:12 | test/mtt-art-geometry-01a27fda | Live tournament artwork and footer geometry proof |
| #13497 | 2026-12-17 05:23 | fix/cashier-contract-follows-set-based-rls-20261216 | Post-deploy contract certifies the set-based cashier read policies |
| #13502 | 2026-12-17 06:01 | harden/cashier-contract-pins-name-their-migration-20261217 | A migration changing a cashier pin must update the post-deploy contract |
| #13503 | 2026-12-17 06:09 | fix/studio-header-portrait-url-20261217 | Table Studio production spec reads the rendered header portrait |
| #13504 | 2026-12-17 06:49 | fix/hero-celebration-published-showdown-20261217 | Lightning cards dealt after the arrival window from frames already on the page |
| #13506 | 2026-12-17 10:15 | feat/multi-day-single-flight-r6-20261217 | Multi-day R6: a sealed stage plan is the only door to the multi-day badge |

Also merged today by other lanes (context): #13494, #13496, #13498, #13499, #13500, #13501, #13505, #13508, #13509, #13510, #13511, #13512. Closed unmerged: #13507.

## 2. Lanes Running Now

| Lane | PRs | State at writing |
| --- | --- | --- |
| Production checks (club-arena-client) | #13518 `lane-prodchecks` "three production checks follow the product" | open |
| Migration drift | no PR opened today at the time of writing | check `gh api "repos/Smarter-Software-PIQ/Smarter-Poker-Club-Arena/pulls?state=all&per_page=50"` |
| CI guards (release-verification) | #13514 `ciguard-memo-ref-lint` "lint refuses a useMemo that reads ref.current while it computes" | open |
| Multi-day go-live (tournaments) | #13515 `lane-multiday2-restart-guard`, #13517 `lane-multiday2-staged-create-ci` | open |
| Platform operations (this lane) | #13519, #13520, #13521, #13522 | see section 3 |
| Horse lane (not in this programme) | #13513 add-on break throughput | open |

## 3. Platform Operations Lane (Today)

| PR | Head | Item | Merge |
| --- | --- | --- | --- |
| #13519 | fd4df7340d | Post-cutover exploit read always reaches an outcome (rolling BEFORE window, 24 h AFTER deadline, `insufficient sample by <time>`), 50 kept | open, scripts change: needs the coordinator's merge (not armed: not docs/test-only) |
| #13520 | e2072579f1 | MTT paid depth 15% in every written source, new law | auto-merge armed |
| #13521 | 2d0e15588a | CLAUDE.md superseded 04:00-only passages labelled | auto-merge armed |
| #13522 | 43f06f346b | Digest "Failed Production Checks" reader, contract and tests | open, scripts change: needs the coordinator's merge |
| this file | (own PR) | handoff | auto-merge armed when opened |

Key facts:

- The daily digest EXISTS (`fn_sp_daily_digest`, `fn_sp_digest_attention`, World Hub `/api/cron/daily-digest`), but has no GitHub identity, so the failed-checks line is not in the email yet. Contract and both plug-in routes: `docs/ops/digest-failed-production-checks.md`. Live read for 2026-12-16: 26 failed Post-Deploy E2E jobs.
- The "three-hour engine report" is `scripts/ops/post-cutover-audit.mjs --exploit-split-at <cutover ISO>` (step 7, `scripts/ops/horse-exploit-report.mjs --gate`). It is run by hand or by an agent, not by `post-cutover-receipt.yml`.
- Commands:

```bash
node scripts/ops/post-cutover-audit.mjs --exploit-split-at 2026-12-16T22:00:00Z          # look for the OUTCOME: line
node scripts/ops/digest-failed-production-checks.mjs --via-gh                               # previous Chicago day
npx vitest run tests/a-cutover-exploit-sample-can-always-complete.law.test.ts tests/the-mtt-paid-depth-has-one-written-source.law.test.ts tests/unit/digestFailedProductionChecks.test.ts
```

## 4. Open Items

1. Merge #13519 and #13522 (scripts under `scripts/ops/`, not release-control inputs; no migration window needed).
2. Wire the failed-checks line into the email (World Hub change with an `actions: read` token, or a Postgres receipt written by `post-deploy-e2e.yml` plus a `fn_sp_digest_attention` rule).
3. Re-run the post-cutover audit for the December 16 cutover after #13519 merges; before 2026-12-17 22:00 UTC (16:00 Chicago) it reads `pending`, after that it is final.
4. Owner memory still holds "every MTT pays the top 12.5%" (October 21); the repository now says 15% everywhere and pins it. The memory note needs updating by the main session.
5. Watch #13514, #13515, #13517, #13518 to merge; confirm the migration-drift lane's PR.

## 5. Multi-Flight Tournaments: Not Started (Assessment Only)

- No flight tables, RPCs, engine paths or UI exist.
- The single-flight schema forbids flights through CHECK constraints.
- Estimated size: 6 to 9 migrations, 6 to 8 engine files, 10 to 14 client files, 10 to 12 test files, two engine releases.
- First risk: the flight registration door (how an entry into a later flight is admitted, funded and carried into the merged day).

## 6. Rules That Govern Every Lane Here

`/home/claude/LANE-RULES.md` (worktree per lane, root-cause fixes only, no em dashes, migrations only through `node scripts/new-migration.mjs` and protected main, release-control and migration PRs merge only 10 to 27 minutes after each three-hourly cycle, changelog plus regression pin for every fix, never claim live without production evidence).
