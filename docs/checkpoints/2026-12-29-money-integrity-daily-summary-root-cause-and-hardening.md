# Checkpoint: Dec 29 Money Integrity Daily Summary Root-Cause Fixes and Hardening

## 1. Policy Receipt, Scope, and Ownership

- **Policy Version**: `2.9` (`manifestSHA256: 67e3aa330dfdfca7c185175488d9f75ee87867aed1b6ea57765d2348aa1845e6`, canonical `/Users/smarter.poker/Documents/{AGENTS.md,AGENT-OPERATING-LAW.md,AGENT-HARDENING-STANDARD.md,AGENT-REFERENCE-INDEX.md}` freshly read at `2026-12-29T18:43:53.189Z` via `node /Users/smarter.poker/Documents/agent-policy.mjs read`, plus `PUBLISHING.md`).
- **Session / Owner**: `antigravity-2ba9cab1`
- **Incident Claim**: `money-summary-mirror-triplicate-and-reconcile-scope` (claimed via `smarter_private.fn_claim_incident_key` at `2026-12-29T17:04:31Z`, bound to PR `#15071`)
- **Worktree / Branch / PR**: `/Volumes/SmarterWork/agent-work/extreme-capacity/money-integrity-2ba9cab1/ca` (`fix/money-integrity-daily-summary-2ba9cab1`, PR `#15071`)
- **Evidence Archive**: `/Volumes/SmarterArchives/agent-evidence/extreme-archive/money-integrity-2ba9cab1`
- **Delivery Classification**: **100% Non-Engine Database + CI Law/PG17 Regression Delivery** (`engineObjectsChanged = []`, `isNonEngineMigration = true`). Ships, merges, installs, and verifies live immediately without waiting for an engine cutover.
- **Exclusions**: No poker engine (`server/src/**`) code modified (`cash_rake_policy` hand-time `bbj_rake_enabled` snapshotting is already active on both regular and Lightning tables); no manual row edits, no cron repair loops, and no watchers.

---

## 2. Production Forensic Chain (Dec 29, 2026 Summary `eb7423a2-35b5-4e73-ba67-09bfaf3ce334`)

On `2026-12-29 14:00:00Z` (`08:00 AM America/Chicago`), `smarter_private.reliability_owner_money_summary` delivered:

```text
MONEY INTEGRITY DAILY SUMMARY, Dec 29, 2026 (Chicago)
3 new critical money-integrity incidents since the last summary:
- ledger_reconcile_log:bbj_over_spec. First seen Dec 28 6:40 PM. It has cleared.
- ledger_reconcile_log:bbj_over_spec. First seen Dec 28 6:40 PM. It has cleared.
- 0.06 chip drift: reporting_mismatch. First seen Dec 28 6:40 PM. It has cleared.
```

Forensic audit of `PokerIQ-Production` (`kuklfnapbkmacvwxktbh`) proved that **all three lines came from ONE single `ledger_reconcile_log` row**:

- `public.ledger_reconcile_log` `114abfa9-ceaf-474a-ba6b-8590324513f3` (`2026-12-29 00:40:00.284Z` / `Dec 28 6:40 PM Chicago`): `entity_type = 'rake_law'`, `entity_id = a0522fac-c559-4a95-91bd-a64b8446a9ee` (table `Cert RH`), `hand_id = d90b1f23-d0af-448e-9484-8e84bd2a22ed` (hand `#63688933`), club `259f734d-31a8-4c3c-a136-d835558af808` (`Cert RH 04306263`, a standalone non-Midway certification fixture club that retired minutes after dealing hand `#63688933`).
- `public.ca_drift_incidents` `99cd9df0-67bd-4517-bcb3-0cad85546e74` (filed with `club_id = NULL, union_id = NULL, table_id = NULL, hand_id = NULL`).
- Three separate critical `smarter_private.reliability_incidents` rows opened from that single drift row:
  1. `6e9c814e-30a9-45f8-96b6-18d97c23a878` (`drift-incidents-backfill`, inbox `#465231`, `ledger_reconcile_log:bbj_over_spec`)
  2. `1446e9b7-62b8-4667-b57a-aab049c0860d` (`financial-alerts-backfill`, inbox `#465232`, `drift_incident:ledger_reconcile_log:bbj_over_spec`)
  3. `495f19e8-d12b-4eba-b4af-c6700ab8c3d8` (`owner-operational-notifications`, inbox `#465233`, `financial_incident:0.06 chip drift: reporting_mismatch`)

---

## 3. Root-Cause Audit: Why & How Each Issue Broke, Authoritative Fix, and Permanent Hardening

### Issue 1: Reconcile-to-Incident Entity Dimension Drop & Midway Scope Leakage

- **Why & How It Broke**:
  1. `public.fn_rake_law_check` wrote `entity_id = v.table_id` without putting `table_id` or `club_id` into `ledger_reconcile_log.metadata`.
  2. Both `public.fn_ca_reconcile_log_to_incident` (trigger `trg_ca_reconcile_log_incident`) and `public.fn_ca_escalate_reconcile_criticals` only mapped `entity_id -> p_club_id` when `entity_type = 'club_treasury'`, passing `NULL` for `p_club_id`, `p_union_id`, `p_table_id`, `p_tournament_id`, and `p_hand_id` on `rake_law`, `chip_circulation`, `insurance_bank`, `seat_stack_exit`, `bomb_award_ledger_gap`, etc. (`fn_ca_escalate_reconcile_criticals` also misclassified `rake_law` and sibling reporting/settlement checks as `ledger_imbalance` on layer `ledger`).
  3. In `public.fn_ca_is_midway_scope`, when all four UUID dimensions and `metadata->>'club_id'/'union_id'` are `NULL`, the function enters its global platform-substrate branch (`RETURN TRUE`), mistaking a table-scoped finding on an isolated certification fixture club (`Cert RH 04306263`) for a global platform alert, while leaving real Midway/Deep Stack incidents devoid of table/club/hand dimensions.
- **Authoritative Source Fix** (`20261229171800_money_summary_single_incident_scope_and_plain_english.sql`):
  - `fn_rake_law_check` joins `public.tables` and stamps `'table_id'` and `'club_id'` directly into `ledger_reconcile_log.metadata`.
  - Both `fn_ca_reconcile_log_to_incident` and `fn_ca_escalate_reconcile_criticals` deterministically extract `club_id`, `union_id`, `table_id`, `tournament_id`, and `hand_id` from `metadata` and `entity_type`/`entity_id` (`rake_law -> table_id`, `club_treasury`/`chip_circulation -> club_id`, `insurance_bank -> union_id/club_id`), hydrate parent `club_id`/`tournament_id`/`union_id` from `public.tables`, `public.tournaments`, `public.clubs`, and `public.union_clubs`, and share identical classification/layer mapping.
- **Permanent Hardening**:
  - Enforced by `tests/money-summary-single-incident-and-plain-english.law.test.ts` (latest corpus inspection) and `tests/unit/moneySummarySingleIncidentAndPlainEnglish.pg.test.ts` (isolated PG17 fail-before/pass-after proving `Cert RH 04306263` is rejected while Midway Union `rake_law` rows carry full `club_id`, `union_id`, `table_id`, and `hand_id`).

### Issue 2: Sibling BBJ Drop-Law Lockstep Gap in `public.fn_rake_bbj_invariants` (`I4_eligible_flop_no_drop`)

- **Why & How It Broke**:
  - Migrations `20261229013000` and `20261229034500` updated 4 of the 5 `bbj-drop-law` functions (`fn_club_bbj_switch_allows_drop`, `fn_effective_bbj_drop`, `fn_rake_law_violations`, `fn_ca_remeasure_entity`) so retired clubs' post-retirement `bbj_rake_enabled = false` flip does not zero historical drops and hand-time `cash_rake_policy->>'bbj_rake_enabled'` snapshots govern. However, `public.fn_rake_bbj_invariants` (`I4_eligible_flop_no_drop`) was left unpatched, causing false `I4_eligible_flop_no_drop` violations on retired clubs with `bbj = 0` and on active clubs whose hand-time `cash_rake_policy->>'bbj_rake_enabled'` was `false`.
- **Authoritative Source Fix**:
  - Updated `public.fn_rake_bbj_invariants` to include `hh.cash_rake_policy` in `scope`, evaluate `I4_eligible_flop_no_drop` against `cash_rake_policy ? 'bbj_rake_enabled'`, and exclude `s.bbj = 0` on `lifecycle_status = 'retired'` clubs.
- **Permanent Hardening**:
  - Covered under `Claim: bbj-drop-law` (`ops/ownership.json`), static corpus assertion in `tests/money-summary-single-incident-and-plain-english.law.test.ts`, and PG17 fail-before (`3` violations) / pass-after (`1` real violation) proof in `tests/unit/moneySummarySingleIncidentAndPlainEnglish.pg.test.ts`.

### Issue 3: Three-Way Mirror Incident Multiplication in `smarter_private.reliability_ingest_alert`

- **Why & How It Broke**:
  1. When `ca_drift_incidents` is the primary record (no `alert_id`), `fn_ca_raise_drift_incident` mirrors the row into `financial_alerts` (`drift_incident:<source>`) with `context.incident_id = <drift_id>` (no `alert_id`). `reliability_ingest_alert` only checked `original_event.context.alert_id`, got `v_record = NULL`, and minted a separate `financial-alerts:drift_incident:...` member and second incident.
  2. When rules `#481` and `#486` (`2026-12-22`) promoted `owner-operational-push` and `owner-operational-notifications` `financial_incident%` mirrors into `money_integrity` incidents, `reliability_ingest_alert` was never taught to extract `original_notification.data.incident_id` (or `original_push.url` `financial-incidents?id=<uuid>`) and join the underlying `financial-alert:<alert_id>` or `drift-incidents:<source>:<drift_id>` member. It opened a third incident (and on `financial_alerts`-originated drift incidents like Nov 30 `7afab1ba`/`6a530715`, opened a second incident).
  3. Additionally, `owner-operational-notifications` is listed in `smarter_private.reliability_sources_without_resolve`; joining a shared member without guarding `p_resolvable` would overwrite `resolvable = true` to `false`.
- **Authoritative Source Fix**:
  - `smarter_private.reliability_ingest_alert` resolves both `v_record` (`alert_id`) and `v_drift_id` (`incident_id`) across `drift-incidents-*`, `financial-alerts-*` (`drift_incident:%`), and `owner-operational-*` (`financial_incident:%`), looks up `public.ca_drift_incidents` by primary key when `v_drift_id` is a UUID (backfilling inner `alert_id`, canonical `d.source`, and missing `table_id`/`tournament_id`/`union_id` scope dimensions), unifies all mirrors onto a single canonical `member_key`, stamps `drift_incident_id` on every observation, and preserves `resolvable = true` on shared record members.
  - `smarter_private.reliability_owner_money_summary` adds defense-in-depth deduplication by canonical `problem_key` (`fa:<financial_alert_id>`, `di:<drift_incident_id>`, `inc:<related_incident_id>`, `inc:<incident_id>`) and checks `public.messenger_send_requests` for any pre-existing `md5('reliability-money-summary:' || v_day::text)::uuid` row before calling `public.fn_send_message_once(...)` so a prior manual send or wording retry can never fail with `23505`.
- **Permanent Hardening**:
  - Install-time rolled-back 3-channel self-probe (`-- @probe-for: smarter_private.reliability_ingest_alert`), static law test, and PG17 fail-before (`3` incidents, `3` summary lines) / pass-after (`1` incident, `3` observations, `resolvable = true`, `1` summary line) proof covering both `ca_drift_incidents`-originated and `financial_alerts`-originated mirror chains.

### Issue 4: Raw Code Identifiers & Missing Context in `smarter_private.ca_owner_money_incident_line`

- **Why & How It Broke**:
  - `ca_owner_money_incident_line` only queried `public.financial_alerts` where `f.source = v_name`. It missed `ca_drift_incidents` (whose mirror `financial_alerts` rows use `source = 'drift_incident:' || v_name` and auto-generated boilerplate `'reporting_mismatch drift 0.06 chips'`), missed `public.operational_alert_events` payload summaries (`weekly-payout`, etc.), never resolved `hand_id -> hand_number` via `public.hand_history`, and fell back to `i.title` (`ledger_reconcile_log:bbj_over_spec`, `0.06 chip drift: reporting_mismatch`, `fn_ca_ledger_replay`, `ledger_invariant.refused`, `WeeklyPayoutNotReadyHalfHourBefore`), while leaving 15-decimal Prometheus rates (`8.205128205128204`) unrounded.
- **Authoritative Source Fix**:
  - `smarter_private.ca_owner_money_incident_line` reads `public.financial_alerts`, `public.operational_alert_events`, `public.ca_drift_incidents`, `public.hand_history`, `public.tables`, `public.tournaments`, `public.clubs`, `public.profiles`, and `public.unions` (each optional table guarded against minimal stubs), translates every `ledger_reconcile_log:*`, `fn_ca_ledger_replay`, `ledger_invariant.*`, `WeeklyPayout*`, and `<n> chip drift: <class>` detector into plain English with recorded/spec amounts and `(table ..., <club/union>, hand <n>)` attribution, and rounds 5+ decimal float rates to 2 decimals.
- **Permanent Hardening**:
  - Install-time self-probe (`-- @probe-for: smarter_private.ca_owner_money_incident_line`) scans recent critical money incidents in production and refuses any UUID leak, raw `ledger_reconcile_log:`, or `chip drift: <enum>` token; backed by static law + PG17 tests.
