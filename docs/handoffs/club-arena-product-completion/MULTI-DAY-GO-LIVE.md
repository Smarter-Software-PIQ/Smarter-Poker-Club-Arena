# Multi-Day Single Flight: Go-Live Package

Lane: tournaments. Written 2026-12-17. **Nothing here has been executed.** The owner (Dan) makes the go-live call; whoever executes follows these steps in order and stops at the first check that does not read as written. Times are America/Chicago.

Design: `MULTI-DAY-DESIGN.md` (sections 9 to 11). Changelogs: `docs/changelog/2026-12-16-mtt-stage-safety.md`, `docs/changelog/2026-12-17-multi-day-single-flight-r6.md`, `docs/changelog/2026-12-17-a-sealed-multi-day-event-never-repeats.md`, `docs/changelog/2026-12-17-a-refused-stage-bag-is-a-durable-blocked-stage.md`, `docs/changelog/2026-12-17-a-held-stage-bag-is-written-down-and-shown-to-operators.md`, `docs/changelog/2026-12-17-staged-create-harness-covers-the-multi-day-badge.md`.

## 0. The One Fact That Shapes The Order

`fn_capability_available('tournament.multi_day.single_flight')` is true for readiness `deployed` and `production_verified` only, and it is the only gate on a new seal (`fn_seal_tournament_stage_plan`, `fn_operator_seal_stage_plan`, the Create Table form's Multi-Day switch). The moment readiness reaches `deployed`, every operator who can create games can create a multi-day event.

An event sealed while the capability was available keeps running after it is withdrawn: `fn_can_continue_multi_day` (20261216182322) admits every stage door for an event whose `accepted_event_operations.capability_versions` recorded `multi-day-v1` at creation. So the pilot is created inside a short `deployed` window, readiness goes straight back to `tested`, and only the pilot carries on. Operators get the switch only at step 5.

## 1. Prerequisites (all read-only; every one must hold)

| # | Check | How | Must read |
|---|-------|-----|-----------|
| P1 | The serving engine contains the stage-safety change (#13482, `da9619c3`) | `curl -s https://engine.smarter.poker/health` -> `releaseSha`; then `gh api repos/Smarter-Software-PIQ/Smarter-Poker-Club-Arena/compare/da9619c3866951a44b90502f4508e91027b82b08...<releaseSha> --jq .status` | `ahead` or `identical` (2026-12-17: `a8fc6e79`, ahead by 24, behind 0) |
| P2 | R6 is installed | Q1 below | `20261217060744` present; guard prosrc md5 `ecd1f31f6276d2a974886465245f9f72`; seal prosrc md5 `104bb67a9b5443bb41d2c77ad89301ab` |
| P3 | The restart-series guard is installed (#13515, window migration, installs at the 04:00 anchor after merge) | Q1 | `20261217152718` present; trigger `trg_tournaments_sealed_multi_day_never_repeats` enabled |
| P4 | The durable blocked stage is installed (#13611) | Q1 | `20261217215729` present |
| P5 | The engine that writes and reopens blocked stages serves (#13616) | P1's compare against #13616's merge commit | `ahead` or `identical` |
| P5a | A Day 2 table is born of its stage resume (#13544, window migration, installs at the 04:00 anchor after merge). Without it production refuses the engine's Day 2 table insert (`STALE_TOURNAMENT_LAUNCH_TABLE`), found by the funded rehearsal | Q1 | `20261217165246` present; `tournament_table_origins_kind_check` admits `stage_resume` |
| P5b | A guarantee overlay is journaled once (#13551). Without it an overlay paid from a club treasury writes two ledger rows for one movement and the entry close is refused by the ledger invariant (-460 balance vs -920 ledger), found by the funded rehearsal | Q1 | `20261217171731` present |
| P6 | No plan, no badge, no recurring badged row exists yet | Q2 | `0 | 0 | 0` |
| P7 | Readiness and revision | Q3 | `planned`, revision `1` (or the revision the last recorded event left) |
| P8 | No maintenance window, freeze or cutover overlaps the pilot's Day 1 end, bag, Day 2 start or finish | `docs/ENGINE-CUTOVER-EVERY-THREE-HOURS.md` cycle times; 04:00-06:00 daily window (`smarter_private.daily_window_policy`) | the bag and the resume land outside 03:30-06:10 and outside each cycle's minus 30 to plus 10 minutes |

```sql
-- Q1: installs and bodies
SELECT (SELECT array_agg(version ORDER BY version) FROM supabase_migrations.schema_migrations
         WHERE version IN ('20261216182322','20261216200206','20261217060744','20261217152718','20261217215729')) AS installed,
       (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.fn_tournaments_refuse_unbuilt_multi_day()'::regprocedure) AS guard_md5,
       (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.fn_seal_tournament_stage_plan(uuid,jsonb)'::regprocedure) AS seal_md5,
       (SELECT tgenabled FROM pg_trigger WHERE tgrelid = 'public.tournaments'::regclass
         AND tgname = 'trg_tournaments_sealed_multi_day_never_repeats') AS restart_guard,
       to_regprocedure('public.fn_record_stage_block(uuid,uuid,integer,text,jsonb)') IS NOT NULL AS block_door;

-- Q2: nothing multi-day exists yet
SELECT (SELECT count(*) FROM public.tournament_stage_plans) || ' | ' ||
       (SELECT count(*) FROM public.tournaments WHERE is_multi_day OR total_days > 1) || ' | ' ||
       (SELECT count(*) FROM public.tournaments WHERE (is_multi_day OR total_days > 1) AND COALESCE(restart_every_minutes,0) > 0);

-- Q3: readiness
SELECT readiness, rule_version, revision, readiness_evidence
  FROM public.platform_capabilities WHERE capability_id = 'tournament.multi_day.single_flight';
SELECT revision, from_readiness, to_readiness, actor_role, recorded_at
  FROM public.platform_capability_events WHERE capability_id = 'tournament.multi_day.single_flight' ORDER BY revision;
```

## 2. Readiness: `planned` -> `implemented` -> `tested` (no one can seal yet)

`fn_set_capability_readiness(p_capability_id, p_readiness, p_rule_version, p_expected_revision, p_evidence)`, as `service_role` (a reviewed workflow or migration under its identity) or a platform admin session. Each call names the revision it read; a stale revision is refused (`CAPABILITY_REVISION_STALE`), a replay is answered without a second event.

```sql
SELECT public.fn_set_capability_readiness('tournament.multi_day.single_flight', 'implemented', 'multi-day-v1', 1,
  jsonb_build_object('migrations', jsonb_build_array('20260924043217','20260924043224','20260924043232','20260924043239',
                     '20261216182322','20261216200206','20261217060744','20261217152718','20261217215729'),
                     'engine_release', '<releaseSha from P1>'));
SELECT public.fn_set_capability_readiness('tournament.multi_day.single_flight', 'tested', 'multi-day-v1', 2,
  jsonb_build_object('harnesses', jsonb_build_array('scripts/ci/test-multi-day-stage-foundation.py',
                     'scripts/ci/test-multi-day-stage-view.py','scripts/ci/test-tournament-staged-create-request.py'),
                     'engine_suite', 'server/src/tournament/MultiDayStageLifecycle.test.ts',
                     'rehearsals', jsonb_build_array('49994565315', '50167594677')));
```

Check after each: Q3 shows the new readiness and revision + 1, and one new event row. `fn_capability_available` is still `false` at `tested`.

## 3. The Pilot Window: `tested` -> `deployed`, create one event, back to `tested`

Do all of 3a to 3d in one sitting, outside P8's windows. Elapsed time is a few minutes.

**3a. Open.** `fn_set_capability_readiness(..., 'deployed', 'multi-day-v1', 3, jsonb_build_object('purpose','pilot creation window','pilot_owner','<operator>'))`. Q3 reads `deployed`; `SELECT fn_capability_available('tournament.multi_day.single_flight')` reads `true`.

**3b. Create the pilot** through production's own create path: the Create Table form's Multi-Day switch (which calls `fn_create_staged_tournament_request`, create and seal in one transaction), signed in as the platform service identity (CLAUDE.md 10.10: `daniel@smarter.poker`, never Dan's personal account), in **Deep Stack Society** (`2a1132b9-5ba2-42e6-9f01-30a7fcffebe3`, a chip house board with 500 assigned horses). Terms:

- No Limit Hold'em MTT, freezeout or rebuy, buy-in and guarantee the club normally runs (the guarantee is funded once, at the entry close, by `zz_ca_fund_overlay_on_lock`; it must be affordable from the club treasury).
- Start about 2 hours out. Late registration about 6 levels. Day 1 ends after a level greater than the late registration, rebuy and add-on levels together (the seal refuses otherwise: `entry_window_crosses_day_end`).
- Day 2 at 12:00 the next day, America/Chicago.
- Not recurring: leave Repeat empty (the seal and, after #13515, the table both refuse a series).
- Horses enter through the same door as every Deep Stack Society MTT and are treated exactly like humans: same buy-in, wallet, seat draw, bag, resume and payout. Nothing in this pilot may filter, exempt or special-case a horse.

**3c. Prove the pilot is sealed, badged and accepted** (Q4). Record its id.

**3d. Close.** `fn_set_capability_readiness(..., 'tested', 'multi-day-v1', 4, jsonb_build_object('pilot', '<pilot id>', 'reason','pilot created; creation closed until the pilot pays out'))`. Q3 reads `tested`; `fn_capability_available` reads `false`; `SELECT fn_can_continue_multi_day('<pilot id>')` as service role reads `true` (Q5). If any other event was sealed inside the window (Q6), it is accepted under the same rule and also continues; note it.

```sql
-- Q4: the pilot is one row, sealed and badged, with its acceptance
SELECT t.id, t.status, t.is_multi_day, t.total_days, t.restart_every_minutes, t.club_id,
       p.stage_count, p.plan_hash = md5(p.plan::text) AS plan_hash_ok,
       (SELECT string_agg(stage_no || '=' || state, ',' ORDER BY stage_no) FROM public.tournament_stages s WHERE s.tournament_id = t.id) AS stages,
       (SELECT count(*) FROM public.tournament_stage_transitions x WHERE x.tournament_id = t.id AND x.kind = 'seal') AS seals,
       a.capability_versions ->> 'tournament.multi_day.single_flight' AS accepted_version, a.continuation, a.concluded_at
  FROM public.tournaments t
  JOIN public.tournament_stage_plans p ON p.tournament_id = t.id
  JOIN public.accepted_event_operations a ON a.event_kind = 'tournament' AND a.event_id = t.id
 WHERE t.id = '<pilot id>';
-- Must read: REGISTERING, true, 2, NULL or 0, Deep Stack Society, 2, true, '1=planned,2=planned', 1, 'multi-day-v1', 'through_conclusion', NULL.

-- Q5 (service role): SELECT public.fn_can_continue_multi_day('<pilot id>');   -- true

-- Q6: every plan sealed so far
SELECT tournament_id, created_at FROM public.tournament_stage_plans ORDER BY created_at;
```

## 4. Run The Pilot Through Bag, Resume And Payout

Watch, do not steer. The engine drives every step; nothing here writes.

| Step | When | Query | Must read |
|------|------|-------|-----------|
| 4a Registration | before start | Q7 | entries with paid funding receipts; humans and horses charged the same buy-in |
| 4b Launch and entry close | start, then late registration end | Q8 | `RUNNING`, one launch receipt, `prize_pool_finalized` true after entry close, overlay funded once if the guarantee exceeds the pool |
| 4c Day 1 end | level = end_after_level | Q9 | `day_end` receipt; stage 1 `day_ending`; tables held (no new hand numbers after the receipt) |
| 4d Bag | all tables at rest | Q9, Q10 | status `BAGGED`; one bag per surviving player; bag sum = felt sum at the watermarks; no live seat; stage 1 `bagged`, stage 2 `scheduled`; pool, rake, payout table, escrow and club treasury identical to Q8 |
| 4e Between days | overnight, includes the 04:00 window and cutovers | Q9, Q10 | unchanged; still `BAGGED`; no `blocked` stage; no ledger row for the event |
| 4f Resume | Day 2 start | Q9, Q11 | resume receipt completed; every entitlement `consumed` once; live seat sum = bag sum; status `RUNNING`; stage 1 `closed`, stage 2 `running` |
| 4g Finish and payout | final hand | Q12 | `COMPLETED` with the terminal receipt; every place paid once; escrow balances zero and closed; obligations settled; rake records written; horses paid exactly as humans |

If any stage reads `blocked`, the operator board shows Needs Attention with the reason (Q13). Do not write rows. The next lease owner reopens it; the cause must be fixed in code first (CLAUDE.md 10.11).

```sql
-- Q7: entries and their funding (humans and horses side by side)
SELECT pr.is_horse, count(*) AS entries, min(f.amount) AS min_paid, max(f.amount) AS max_paid, sum(f.amount) AS total
  FROM public.tournament_players tp
  JOIN public.profiles pr ON pr.id = tp.user_id
  LEFT JOIN public.tournament_participant_funding_receipts f ON f.tournament_id = tp.tournament_id AND f.user_id = tp.user_id
 WHERE tp.tournament_id = '<pilot id>' GROUP BY 1;

-- Q8: money image (repeat at every later step and compare)
SELECT t.status, t.prize_pool, t.total_rake, t.bounty_pool, t.guaranteed_prize, t.prize_pool_finalized, t.payout_structure,
       (SELECT count(*) FROM public.tournament_launch_receipts r WHERE r.tournament_id = t.id) AS launches,
       (SELECT to_jsonb(e) - 'tournament_id' FROM public.tournament_escrow e WHERE e.tournament_id = t.id) AS escrow,
       (SELECT chip_pool FROM public.clubs c WHERE c.id = t.club_id) AS club_treasury,
       (SELECT count(*) FROM public.chip_ledger l WHERE l.tournament_id = t.id) AS ledger_rows
  FROM public.tournaments t WHERE t.id = '<pilot id>';

-- Q9: stages and receipts
SELECT stage_no, state, end_after_level, scheduled_start_utc, schedule_generation, state_changed_at
  FROM public.tournament_stages WHERE tournament_id = '<pilot id>' ORDER BY stage_no;
SELECT stage_no, kind, created_at, facts FROM public.tournament_stage_transitions
 WHERE tournament_id = '<pilot id>' ORDER BY created_at;

-- Q10: bag conservation
SELECT (SELECT count(*) || ':' || sum(stack) FROM public.tournament_stage_bags WHERE tournament_id = '<pilot id>') AS bags,
       (SELECT sum(seat_stack_sum) FROM public.tournament_stage_bag_watermarks WHERE tournament_id = '<pilot id>') AS watermark_felt,
       (SELECT count(*) FROM public.table_seats s JOIN public.tables tb ON tb.id = s.table_id
         WHERE tb.tournament_id = '<pilot id>' AND s.left_at IS NULL) AS live_seats,
       (SELECT sum(chips) FROM public.tournament_players WHERE tournament_id = '<pilot id>' AND status::text = 'playing') AS roster_chips;

-- Q11: resume
SELECT (SELECT count(*) FILTER (WHERE state = 'consumed') || '/' || count(*) FROM public.tournament_qualification_entitlements
         WHERE tournament_id = '<pilot id>') AS consumed,
       (SELECT sum(s.stack) FROM public.table_seats s JOIN public.tables tb ON tb.id = s.table_id
         WHERE tb.tournament_id = '<pilot id>' AND s.left_at IS NULL) AS felt,
       (SELECT completed_at FROM public.tournament_stage_resume_receipts WHERE tournament_id = '<pilot id>') AS resume_completed;

-- Q12: settlement
SELECT t.status, t.ended_at,
       (SELECT jsonb_agg(jsonb_build_object('place', o.place, 'owed', o.amount_owed, 'paid', o.amount_paid, 'settled', o.settled_at) ORDER BY o.place)
          FROM public.tournament_obligations o WHERE o.tournament_id = t.id) AS obligations,
       (SELECT to_jsonb(e) - 'tournament_id' FROM public.tournament_escrow e WHERE e.tournament_id = t.id) AS escrow,
       (SELECT count(*) FROM public.rake_records r WHERE r.tournament_id = t.id) AS rake_records,
       (SELECT jsonb_agg(jsonb_build_object('pos', p.position, 'prize', p.prize, 'horse', pr.is_horse) ORDER BY p.position)
          FROM public.tournament_players p JOIN public.profiles pr ON pr.id = p.user_id
         WHERE p.tournament_id = t.id AND p.prize > 0) AS paid_places
  FROM public.tournaments t WHERE t.id = '<pilot id>';

-- Q13: a held day (also visible to operators through fn_operator_stage_attention)
SELECT stage_no, created_at, facts FROM public.tournament_stage_transitions
 WHERE tournament_id = '<pilot id>' AND kind IN ('blocked','unblocked') ORDER BY created_at;
```

## 5. Readiness: `tested` -> `deployed` -> `production_verified` (operators get the switch)

Only after Q12 reads `COMPLETED`, every place paid once, escrow closed at zero, and no `blocked` receipt remained unreopened:

```sql
SELECT public.fn_set_capability_readiness('tournament.multi_day.single_flight', 'deployed', 'multi-day-v1', 5,
  jsonb_build_object('pilot', '<pilot id>', 'pilot_completed_at', '<ended_at>', 'engine_release', '<releaseSha>'));
SELECT public.fn_set_capability_readiness('tournament.multi_day.single_flight', 'production_verified', 'multi-day-v1', 6,
  jsonb_build_object('pilot', '<pilot id>', 'queries', 'MULTI-DAY-GO-LIVE.md Q4-Q12 all as written', 'verified_by', '<who>'));
```

The client reads readiness through `usePlatformCapability`; the Multi-Day switch on the Create Table form appears for operators once `fn_capability_available` is true.

## 6. Stop And Roll Back

- At any point before step 5: `fn_set_capability_readiness(..., 'tested', ...)` closes creation. Accepted events continue to their finish; nothing is cancelled.
- A started or bagged event never cancels (`atomic_cancel_tournament` refuses `BAGGED`); it resumes and settles.
- A `blocked` day: read Q13 and the operator notice, fix the cause in code (root cause, CLAUDE.md 10.11), ship it through a cutover; the next owner reopens the day and the bag runs.
- Multi-flight (R7) does not exist and is not part of this go-live.

## 7. What Was Proven Before This Package, And Where

| Proof | Where |
|-------|-------|
| Serving engine contains #13482 | P1, 2026-12-17 (compare `da9619c3...a8fc6e79`: ahead 24, behind 0) |
| Guard, seal, bag, resume through production's triggers | rehearsal run 49994565315 (R6) |
| Funded create, paid entries (3 humans, 3 horses, 100.00 each), launch, overlay funded once (460.00 from the club treasury), bag, resume, five busts through `fn_eliminate_tournament_player_atomic` | funded settlement rehearsal (`scripts/dev/rehearsals/20261217213000_a_resumed_multi_day_event_settles_with_funded_entries.verify.sql`, #13612): run 50167594677 passed with #13544 and #13551 installed (pool 1,000.00, overlay 460.00 journaled once, 60,000 chips bagged and reseated, winner paid 1,000.00, rake 60.00, escrow exactly zero); contrast run 50168996537 without them failed as expected |
| Badge through production's guard and seal in the atomic create | `scripts/ci/test-tournament-staged-create-request.py` (R6 cases) |
| Restart series refused after the seal | `scripts/ci/test-multi-day-stage-view.py`, `a_sealed_multi_day_event_never_becomes_a_restart_series` |
| Blocked stage, operator reason, reopen | `scripts/ci/test-multi-day-stage-view.py`, `a_refused_bag_is_a_durable_blocked_stage_...`; `server/src/tournament/MultiDayStageLifecycle.test.ts` |
