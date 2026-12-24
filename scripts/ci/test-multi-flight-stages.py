#!/usr/bin/env python3
"""Multi-flight tournaments (multi-flight-v1) on real PostgreSQL.

The fixture and the whole single-flight chain are taken from
scripts/ci/test-multi-day-stage-view.py, which itself builds on
scripts/ci/test-multi-day-stage-foundation.py: that harness is run to the end
first (every one of its cases passes again here), so the multi-flight
migrations install on exactly the chain production holds. Then:

  step 2 (20261217165525): the flight seal, its operator door, continuation
    and the fence around the single-flight stage RPCs (see run_seal).

  step 1 (20261217164610): the stage vocabulary and the flight memberships.
    - refuses any drifted preimage and changes nothing;
    - installs over the original vocabulary AND over #13526's (blocked /
      unblocked kept), every live proof holds;
    - single-flight rows keep their old meaning (a single-flight plan cannot
      carry the flight rule version, a day still has no flight label);
    - a flight is always day 1 with a label 1A..1Z, unique per event, sealed;
    - a membership: writer marker required, starts registered, only on a
      flight stage of a multi-flight plan, one funding receipt each, one live
      membership per player (re-entry only after elimination, a qualified
      player never buys again), only the legal state moves, permanent;
    - a membership yields at most one bag.

Usage: PG_BIN=/usr/lib/postgresql/17/bin python3 -B scripts/ci/test-multi-flight-stages.py
Must not run as root (initdb refuses). Prints one PASS line per case.
"""
import argparse
import importlib.util
import json
import os
import re
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('multi_day_view', HERE / 'test-multi-day-stage-view.py')
V = importlib.util.module_from_spec(spec)
spec.loader.exec_module(V)
F = V.F
MIG = F.MIG
# Spelled out so the CI classifier admits this job when the migration changes.
MIGRATIONS = 'supabase/migrations'
assert MIG == HERE.parents[1] / MIGRATIONS

VOCABULARY = '20261217164610_multi_flight_stage_vocabulary_and_flight_memberships.sql'
SEAL = '20261217165525_multi_flight_seal_continuation_and_single_flight_fence.sql'
CUSTODY = '20261217172635_multi_flight_start_bag_and_merge_custody.sql'
DOOR = '20261217173915_multi_flight_registration_door_and_guarantee_waits_for_the_l.sql'
RECEIPT_TRIGGER = '20261217174003_multi_flight_membership_follows_its_funding_receipt.sql'
GAPS = '20261217180325_multi_flight_early_bag_per_flight_limits_and_closed_doors.sql'
CREATE = '20261217180843_staged_tournament_creation_seals_a_flight_plan.sql'
PREIMAGES = HERE / 'fixtures' / 'multi-flight-door' / 'production-preimages.json'
FUNDING = '20260917233447_tournament_original_funding_and_obligation_receipts.sql'

MF = 'a3000000-0000-4000-8000-000000000001'      # a multi-flight event
MF_OTHER = 'a3000000-0000-4000-8000-000000000002'
CLUB = F.CLUB
P1, P2, P3 = ('e3000000-0000-4000-8000-00000000000%d' % i for i in (1, 2, 3))
HORSE = 'e3000000-0000-4000-8000-0000000000aa'


def body(source):
    """The migration without its own BEGIN/COMMIT, to run inside a rollback."""
    inner = source.split('\nBEGIN;\n', 1)[1]
    return inner.rsplit('\nCOMMIT;', 1)[0]


def writer(tournament):
    return "SELECT set_config('app.multi_day_stage_writer', '%s', true);" % tournament


def seed_flight_plan(c, tournament):
    """A sealed-shape multi-flight plan written directly under the writer
    marker (the seal RPC is step 2): 1A, 1B, then Day 2."""
    plan = {'time_zone': 'America/Chicago', 'stages': [
        {'stage_no': 1, 'kind': 'flight', 'flight_label': '1A', 'end_after_level': 12},
        {'stage_no': 2, 'kind': 'flight', 'flight_label': '1B', 'end_after_level': 12,
         'scheduled_start_utc': '2099-01-01T17:00:00Z'},
        {'stage_no': 3, 'kind': 'day', 'day_no': 2, 'scheduled_start_utc': '2099-01-02T17:00:00Z'}]}
    text = json.dumps(plan)
    c.psql("""
INSERT INTO public.tournaments (id, name, club_id, status, tournament_type, variant, start_time)
VALUES ('%(t)s', 'Flights', '%(club)s', 'REGISTERING', 'MTT', 'nlh', now() + interval '1 hour');
BEGIN;
%(w)s
INSERT INTO public.tournament_stage_plans (tournament_id, capability_id, rule_version, time_zone, stage_count, plan, plan_hash)
VALUES ('%(t)s', 'tournament.multi_day.multi_flight', 'multi-flight-v1', 'America/Chicago', 3, '%(p)s'::jsonb, md5('%(p)s'::jsonb::text));
INSERT INTO public.tournament_stages (tournament_id, stage_no, kind, day_no, flight_label, end_after_level, scheduled_start_utc)
VALUES ('%(t)s', 1, 'flight', 1, '1A', 12, NULL),
       ('%(t)s', 2, 'flight', 1, '1B', 12, '2099-01-01T17:00:00Z'),
       ('%(t)s', 3, 'day', 2, NULL, NULL, '2099-01-02T17:00:00Z');
COMMIT;
""" % {'t': tournament, 'club': CLUB, 'w': writer(tournament), 'p': text})


def membership(c, tournament, user, stage, receipt, operation='entry', state=None, error=None, marker=True):
    cols = 'tournament_id, flight_stage_no, user_id, registration_id, funding_receipt_id, operation'
    vals = "'%s', %d, '%s', gen_random_uuid(), '%s', '%s'" % (tournament, stage, user, receipt, operation)
    if state:
        cols += ', state'
        vals += ", '%s'" % state
    sql = 'BEGIN; %s INSERT INTO public.tournament_flight_memberships (%s) VALUES (%s) RETURNING id; COMMIT;' % (
        writer(tournament) if marker else '', cols, vals)
    if error:
        return c.psql(sql, error=error)
    out = c.psql(sql).splitlines()
    assert len(out) >= 2 and out[-1] != tournament, out
    return out[-1]


def move(c, tournament, member_id, state, error=None):
    sql = "BEGIN; %s UPDATE public.tournament_flight_memberships SET state = '%s', state_changed_at = clock_timestamp() WHERE id = '%s' RETURNING state; COMMIT;" % (
        writer(tournament), state, member_id)
    if error:
        return c.psql(sql, error=error)
    assert c.psql(sql).splitlines()[-1] == state, member_id


def receipt(n):
    return 'f3000000-0000-4000-8000-%012d' % n


def run_vocabulary(c):
    ok = F.ok
    source = (MIG / VOCABULARY).read_text()
    stage_check = ("SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid='public.tournament_stages'::regclass"
                   " AND conname='tournament_stages_state_check'")
    kind_check = ("SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid='public.tournament_stage_transitions'::regclass"
                  " AND conname='tournament_stage_transitions_kind_check'")
    before = (c.val(stage_check), c.val(kind_check))

    # ---- drift refuses and changes nothing --------------------------------
    assert source.count("'CHECK ((next_stage_no = (stage_no + 1)))'") == 1
    c.psql(source.replace("'CHECK ((next_stage_no = (stage_no + 1)))'", "'CHECK (changed)'"),
           error='MULTI_FLIGHT_STAGE_CHECK_PREIMAGE_CHANGED')
    c.psql(source.replace("''resuming''::text, ''closed''::text])))'\n     AND v_state",
                          "''resuming''::text, ''gone''::text])))'\n     AND v_state"),
           error='MULTI_FLIGHT_STAGE_STATE_CHECK_CHANGED')
    assert (c.val(stage_check), c.val(kind_check)) == before
    assert c.val("SELECT to_regclass('public.tournament_flight_memberships') IS NULL") == 't'
    ok('vocabulary_refuses_any_drifted_preimage', 'nothing changed')

    # ---- #13526 may install first: blocked and unblocked are kept ---------
    out = c.psql("""
BEGIN;
ALTER TABLE public.tournament_stages DROP CONSTRAINT tournament_stages_state_check,
  ADD CONSTRAINT tournament_stages_state_check
  CHECK (state IN ('planned','running','day_ending','blocked','bagged','scheduled','resuming','closed'));
ALTER TABLE public.tournament_stage_transitions DROP CONSTRAINT tournament_stage_transitions_kind_check,
  ADD CONSTRAINT tournament_stage_transitions_kind_check
  CHECK (kind IN ('seal','day_end','bag','reschedule','resume_begin','resume_complete','blocked','unblocked'));
%s
%s;
%s;
ROLLBACK;""" % (body(source), stage_check, kind_check))
    lines = out.splitlines()
    assert "'blocked'" in lines[-2] and "'registering'" in lines[-2] and "'cancelled'" in lines[-2], lines[-2]
    assert "'unblocked'" in lines[-1] and "'flight_start_begin'" in lines[-1] and "'entries_closed'" in lines[-1], lines[-1]
    assert (c.val(stage_check), c.val(kind_check)) == before
    ok('vocabulary_installs_after_13526_and_keeps_blocked')

    # ---- the real install ------------------------------------------------
    c.psql(source)
    proofs = re.findall(r'^-- @live-proof: (.+?)\s*$', source, re.M)
    assert len(proofs) == 5, proofs
    for proof in proofs:
        assert c.val('SELECT (%s)::text' % proof) == 'true', proof
    assert "'blocked'" not in c.val(stage_check)
    c.psql(source, error='MULTI_FLIGHT_MEMBERSHIP_TABLE_NAME_TAKEN')
    # Every live proof of the single-flight chain still holds.
    for name in (V.CANDIDATE, V.SAFETY, V.QUALIFIERS, V.BADGE):
        for proof in re.findall(r'^-- @live-proof: (.+?)\s*$', (MIG / name).read_text(), re.M):
            assert c.val('SELECT (%s)::text' % proof) == 'true', (name, proof)
    ok('vocabulary_installs_over_the_production_chain', '%d proofs; a second install refused' % len(proofs))

    # ---- single-flight meaning is unchanged ------------------------------
    c.psql("BEGIN; %s INSERT INTO public.tournament_stage_plans (tournament_id, capability_id, rule_version, time_zone,"
           " stage_count, plan, plan_hash) VALUES ('%s', 'tournament.multi_day.single_flight', 'multi-flight-v1',"
           " 'UTC', 2, '{}', md5('x')); COMMIT;" % (writer(F.T3), F.T3),
           error='tournament_stage_plans_capability_pair_check')
    c.psql("BEGIN; %s INSERT INTO public.tournament_stage_plans (tournament_id, capability_id, rule_version, time_zone,"
           " stage_count, plan, plan_hash) VALUES ('%s', 'tournament.multi_day.multi_flight', 'multi-day-v1',"
           " 'UTC', 2, '{}', md5('x')); COMMIT;" % (writer(F.T3), F.T3),
           error='tournament_stage_plans_capability_pair_check')
    sealed = c.val("SELECT string_agg(kind || day_no || COALESCE(flight_label, '-'), ',' ORDER BY stage_no)"
                   " FROM public.tournament_stages WHERE tournament_id = '%s'" % F.T1)
    assert sealed == 'day1-,day2-', sealed
    ok('single_flight_rows_keep_their_meaning', 'capability and rule version only as a pair')


def run_vocabulary_cases(c):
    ok = F.ok
    # ---- flight stages ---------------------------------------------------
    seed_flight_plan(c, MF)
    base = "BEGIN; %s INSERT INTO public.tournament_stages (tournament_id, stage_no, kind, day_no, flight_label, scheduled_start_utc) VALUES ('%s', 9, %%s, '2099-02-01T00:00:00Z'); COMMIT;" % (writer(MF), MF)
    c.psql(base % "'flight', 2, '1C'", error='tournament_stages_kind_check')
    c.psql(base % "'flight', 1, '2A'", error='tournament_stages_kind_check')
    c.psql(base % "'flight', 1, NULL", error='tournament_stages_kind_check')
    c.psql(base % "'day', 2, '1C'", error='tournament_stages_kind_check')
    c.psql(base % "'day', 10, NULL", error='tournament_stages_kind_check')
    c.psql(base % "'flight', 1, '1A'", error='tournament_stages_one_flight_label')
    c.psql("BEGIN; %s UPDATE public.tournament_stages SET flight_label = '1Z' WHERE tournament_id = '%s' AND stage_no = 1; COMMIT;"
           % (writer(MF), MF), error='MULTI_DAY_STAGE_STRUCTURE_IS_SEALED')
    c.psql("BEGIN; %s UPDATE public.tournament_stages SET state = 'registering' WHERE tournament_id = '%s' AND stage_no = 2; COMMIT;"
           % (writer(MF), MF))
    c.psql("BEGIN; %s UPDATE public.tournament_stages SET state = 'cancelled' WHERE tournament_id = '%s' AND stage_no = 2; COMMIT;"
           % (writer(MF), MF))
    c.psql("BEGIN; %s UPDATE public.tournament_stages SET state = 'planned' WHERE tournament_id = '%s' AND stage_no = 2; COMMIT;"
           % (writer(MF), MF))
    ok('a_flight_is_day_one_with_one_sealed_label', 'registering and cancelled admitted')

    # ---- memberships -----------------------------------------------------
    membership(c, MF, P1, 1, receipt(1), marker=False, error='MULTI_DAY_STAGE_WRITER_REQUIRED')
    membership(c, MF, P1, 1, receipt(1), state='playing', error='MULTI_FLIGHT_MEMBERSHIP_STARTS_REGISTERED')
    membership(c, MF, P1, 3, receipt(1), error='MULTI_FLIGHT_MEMBERSHIP_NEEDS_A_FLIGHT_STAGE')
    membership(c, F.T1, P1, 1, receipt(1), error='MULTI_FLIGHT_MEMBERSHIP_NEEDS_A_FLIGHT_STAGE')
    membership(c, MF, P1, 1, receipt(1), operation='rebuy', error='tournament_flight_memberships_operation_check')
    m1 = membership(c, MF, P1, 1, receipt(1))
    membership(c, MF, P1, 2, receipt(2), error='tournament_flight_memberships_one_live')
    membership(c, MF, P2, 1, receipt(1), error='tournament_flight_memberships_funding_receipt_id_key')
    ok('a_membership_is_written_only_by_the_flight_writer_on_a_flight', 'one receipt, one live membership')

    move(c, MF, m1, 'qualified', error='MULTI_FLIGHT_MEMBERSHIP_TRANSITION_REFUSED')
    move(c, MF, m1, 'eliminated', error='MULTI_FLIGHT_MEMBERSHIP_TRANSITION_REFUSED')
    move(c, MF, m1, 'playing')
    move(c, MF, m1, 'registered', error='MULTI_FLIGHT_MEMBERSHIP_TRANSITION_REFUSED')
    move(c, MF, m1, 'eliminated')
    # Re-entry into the next flight only after elimination.
    m1b = membership(c, MF, P1, 2, receipt(3), operation='reentry')
    move(c, MF, m1, 'playing', error='MULTI_FLIGHT_MEMBERSHIP_TRANSITION_REFUSED')
    # A horse is admitted and refused by exactly the same rows.
    h = membership(c, MF, HORSE, 1, receipt(4))
    move(c, MF, h, 'playing')
    move(c, MF, h, 'qualified')
    membership(c, MF, HORSE, 2, receipt(5), operation='reentry', error='tournament_flight_memberships_one_live')
    move(c, MF, h, 'eliminated', error='MULTI_FLIGHT_MEMBERSHIP_TRANSITION_REFUSED')
    m2 = membership(c, MF, P2, 2, receipt(6))
    move(c, MF, m2, 'refunded')
    m2b = membership(c, MF, P2, 2, receipt(7))
    assert m2b != m2
    ok('re_entry_only_after_elimination_and_a_qualifier_never_buys_again', 'horse identical; refund frees the seat')

    c.psql("BEGIN; %s UPDATE public.tournament_flight_memberships SET funding_receipt_id = '%s' WHERE id = '%s'; COMMIT;"
           % (writer(MF), receipt(99), m1b), error='MULTI_FLIGHT_MEMBERSHIP_IDENTITY_IS_IMMUTABLE')
    c.psql("BEGIN; %s UPDATE public.tournament_flight_memberships SET flight_stage_no = 1 WHERE id = '%s'; COMMIT;"
           % (writer(MF), m1b), error='MULTI_FLIGHT_MEMBERSHIP_IDENTITY_IS_IMMUTABLE')
    c.psql("BEGIN; %s DELETE FROM public.tournament_flight_memberships WHERE id = '%s'; COMMIT;" % (writer(MF), m1b),
           error='MULTI_FLIGHT_MEMBERSHIP_IS_PERMANENT')
    c.psql("TRUNCATE public.tournament_flight_memberships CASCADE;", error='MULTI_FLIGHT_MEMBERSHIP_IS_PERMANENT')
    for role in ('anon', 'authenticated', 'service_role'):
        c.psql("SET ROLE %s; SELECT count(*) FROM public.tournament_flight_memberships WHERE false;" % role,
               **({} if role == 'service_role' else {'error': 'permission denied'}))
        c.psql("SET ROLE %s; INSERT INTO public.tournament_flight_memberships (tournament_id, flight_stage_no, user_id,"
               " registration_id, funding_receipt_id, operation) VALUES ('%s', 1, '%s', gen_random_uuid(), gen_random_uuid(), 'entry');"
               % (role, MF, P3), error='permission denied')
    ok('a_membership_is_permanent_and_browser_invisible')

    # ---- one membership, at most one bag ---------------------------------
    bag = ("INSERT INTO public.tournament_stage_transitions (id, tournament_id, stage_no, kind, idempotency_key, facts)"
           " VALUES ('c3000000-0000-4000-8000-000000000001', '%s', 1, 'bag', 'bag:%s:1', '{}');" % (MF, MF))
    row = ("INSERT INTO public.tournament_stage_bags (tournament_id, stage_no, bag_id, registration_id, user_id, stack,"
           " bounty_head, source_table_id, source_seat_id, source_seat_number, membership_id) VALUES"
           " ('%s', 1, 'c3000000-0000-4000-8000-000000000001', gen_random_uuid(), '%%s', 5000, 0, gen_random_uuid(),"
           " gen_random_uuid(), 1, '%s');" % (MF, h))
    flight_rpc = "SELECT set_config('app.multi_flight_stage_rpc', '%s', true);" % MF
    c.psql("BEGIN; %s %s %s %s %s COMMIT;" % (writer(MF), flight_rpc, bag, row % HORSE, row % P3),
           error='tournament_stage_bags_membership_id_key')
    ok('a_membership_yields_at_most_one_bag')


MF2 = 'a3000000-0000-4000-8000-000000000003'    # sealed through the RPC
MF3 = 'a3000000-0000-4000-8000-000000000004'    # created before readiness
MF4 = 'a3000000-0000-4000-8000-000000000005'    # sealed through the operator door
SF = 'a3000000-0000-4000-8000-000000000006'     # a later single-flight event


def flight_plan(flights=2, end=12, days=1, labels=None, ends=None, starts=None, extra=None):
    stages = []
    for i in range(flights):
        stage = {'stage_no': i + 1, 'kind': 'flight', 'flight_label': (labels or [])[i] if labels else '1' + chr(65 + i),
                 'end_after_level': (ends[i] if ends else end)}
        if i:
            stage['scheduled_start_utc'] = (starts[i] if starts else '2099-01-0%dT17:00:00Z' % i)
        stages.append(stage)
    for d in range(days):
        n = flights + d
        stage = {'stage_no': n + 1, 'kind': 'day', 'day_no': d + 2, 'scheduled_start_utc': '2099-02-0%dT17:00:00Z' % (d + 1)}
        if d < days - 1:
            stage['end_after_level'] = end + 8 * (d + 1)
        stages.append(stage)
    if extra:
        extra(stages)
    return {'time_zone': 'America/Chicago', 'stages': stages}


def seal_flights(c, tournament, plan):
    return c.rpc("public.fn_seal_tournament_flight_plan('%s', '%s'::jsonb)" % (tournament, json.dumps(plan)))


def set_multi_flight(c, readiness, revision):
    evidence = "'{\"harness\":\"test-multi-flight-stages\"}'::jsonb" if readiness in ('deployed', 'production_verified') else "'{}'::jsonb"
    c.psql("SET request.jwt.claims = '{\"role\":\"service_role\"}'; SELECT public.fn_set_capability_readiness("
           "'tournament.multi_day.multi_flight', '%s', 'multi-flight-v1', %d, %s);" % (readiness, revision, evidence))


def new_event(c, tournament, late=4, name='Flights'):
    c.psql("INSERT INTO public.tournaments (id, name, club_id, status, tournament_type, variant, start_time, late_reg_levels,"
           " rebuy_levels, addon_levels) VALUES ('%s', '%s', '%s', 'REGISTERING', 'MTT', 'nlh', now() + interval '1 hour', %d, 0, 0);"
           % (tournament, name, CLUB, late))


def run_seal(c):
    ok = F.ok
    source = (MIG / SEAL).read_text()
    guard_md5 = "SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.fn_tournaments_refuse_unbuilt_multi_day()'::regprocedure"
    # The guard this chain installs is the body production holds (read 2026-12-17).
    assert c.val(guard_md5) == 'ecd1f31f6276d2a974886465245f9f72', c.val(guard_md5)
    c.psql(source.replace("'ecd1f31f6276d2a974886465245f9f72'", "'changed'"), error='MULTI_DAY_GUARD_SOURCE_CHANGED')
    assert c.val("SELECT to_regprocedure('public.fn_seal_tournament_flight_plan(uuid,jsonb)') IS NULL") == 't'
    new_event(c, MF3)          # accepted while multi-flight is planned
    c.psql(source)
    proofs = re.findall(r'^-- @live-proof: (.+?)\s*$', source, re.M)
    assert len(proofs) == 5, proofs
    for proof in proofs:
        assert c.val('SELECT (%s)::text' % proof) == 'true', proof
    c.psql(source, error='MULTI_FLIGHT_SEAL_NAME_TAKEN')
    for name in (V.CANDIDATE, V.SAFETY, V.QUALIFIERS, VOCABULARY):
        for proof in re.findall(r'^-- @live-proof: (.+?)\s*$', (MIG / name).read_text(), re.M):
            assert c.val('SELECT (%s)::text' % proof) == 'true', (name, proof)
    ok('seal_installs_over_the_production_guard_only', '%d proofs; guard drift and a second install refused' % len(proofs))


def run_seal_cases(c):
    ok = F.ok

    # ---- capability gate -------------------------------------------------
    assert seal_flights(c, MF3, flight_plan())['reason'] == 'capability_unavailable'
    set_multi_flight(c, 'deployed', 1)
    assert seal_flights(c, MF3, flight_plan())['reason'] == 'acceptance_version_missing'
    new_event(c, MF2)
    new_event(c, MF4)
    ok('the_seal_needs_the_capability_and_the_events_own_acceptance')

    # ---- plan validation -------------------------------------------------
    bad = [
        (flight_plan(flights=1), 'stage_count_out_of_range'),
        (flight_plan(flights=1, days=2), 'flight_count_out_of_range'),
        (flight_plan(labels=['1A', '1C']), 'flight_order_invalid'),
        (flight_plan(ends=[12, 13]), 'flight_end_levels_differ'),
        (flight_plan(starts=[None, '2000-01-01T00:00:00Z']), 'stage_start_invalid'),
        (flight_plan(flights=3, starts=[None, '2099-01-02T17:00:00Z', '2099-01-01T17:00:00Z']), 'stage_start_invalid'),
        (flight_plan(flights=3, days=0), 'merge_day_missing'),
        (flight_plan(end=4), 'entry_window_crosses_day_end'),
        (flight_plan(extra=lambda st: st[-1].__setitem__('day_no', 3)), 'day_order_invalid'),
        (flight_plan(extra=lambda st: st[-1].__setitem__('end_after_level', 20)), 'stage_end_level_invalid'),
        (flight_plan(extra=lambda st: st[2].__setitem__('flight_label', '1C')), 'day_order_invalid'),
        (flight_plan(extra=lambda st: st[0].__setitem__('day_no', 1)), 'flight_order_invalid'),
        (flight_plan(extra=lambda st: st.insert(1, st.pop(2)) or [x.__setitem__('stage_no', i + 1) for i, x in enumerate(st)]),
         'flight_count_out_of_range'),
        (flight_plan(flights=3, extra=lambda st: st.insert(2, st.pop(3)) or st[2].__setitem__('end_after_level', 20)
                     or [x.__setitem__('stage_no', i + 1) for i, x in enumerate(st)]),
         'flight_order_invalid'),
        (flight_plan(extra=lambda st: st[0].__setitem__('note', 'x')), 'plan_shape_invalid'),
    ]
    for plan, reason in bad:
        answer = seal_flights(c, MF2, plan)
        assert answer.get('reason') == reason, (reason, answer, plan)
    assert c.val("SELECT count(*) FROM public.tournament_stage_plans WHERE tournament_id = '%s'" % MF2) == '0'
    ok('every_malformed_flight_plan_is_refused_whole', '%d plans' % len(bad))

    # ---- a valid seal ----------------------------------------------------
    plan = flight_plan(flights=3, days=2)
    sealed = seal_flights(c, MF2, plan)
    assert sealed['ok'] is True and sealed['replay'] is False and sealed['flights'] == 3 and sealed['days'] == 3, sealed
    rows = c.val("SELECT string_agg(stage_no || kind || day_no || COALESCE(flight_label, '-') || COALESCE(end_after_level::text, 'n') || state, ',' ORDER BY stage_no)"
                 " FROM public.tournament_stages WHERE tournament_id = '%s'" % MF2)
    assert rows == '1flight11A12planned,2flight11B12planned,3flight11C12planned,4day2-20planned,5day3-nplanned', rows
    assert c.val("SELECT is_multi_day || ':' || total_days FROM public.tournaments WHERE id = '%s'" % MF2) == 'true:3'
    assert seal_flights(c, MF2, plan)['replay'] is True
    assert seal_flights(c, MF2, flight_plan())['reason'] == 'plan_already_sealed'
    single = {'time_zone': 'UTC', 'stages': [{'stage_no': 1, 'end_after_level': 12},
                                             {'stage_no': 2, 'scheduled_start_utc': '2099-01-01T17:00:00Z'}]}
    assert c.rpc("public.fn_seal_tournament_stage_plan('%s', '%s'::jsonb)" % (MF2, json.dumps(single)))['reason'] == 'plan_already_sealed'
    c.psql("UPDATE public.tournaments SET total_days = 5 WHERE id = '%s';" % MF2, error='permanent')
    ok('a_flight_plan_seals_once_with_its_badge', '3 flights, days 2 and 3, total_days 3, replay and conflict answered')

    # ---- the fence -------------------------------------------------------
    insert = ("BEGIN; %s %s INSERT INTO public.tournament_stage_transitions (tournament_id, stage_no, kind, idempotency_key, facts)"
              " VALUES ('%s', 1, '%s', '%s', '{}'); ROLLBACK;")
    for kind in ('day_end', 'bag', 'reschedule', 'resume_begin', 'resume_complete'):
        c.psql(insert % (writer(MF2), '', MF2, kind, kind + ':probe'), error='MULTI_FLIGHT_STAGE_NEEDS_THE_FLIGHT_RPCS')
    c.psql(insert % (writer(MF2), "SELECT set_config('app.multi_flight_stage_rpc', '%s', true);" % MF2, MF2,
                     'flight_start_begin', 'flight:probe'))
    c.psql(insert % (writer(MF2), "SELECT set_config('app.multi_flight_stage_rpc', '%s', true);" % F.T1, MF2,
                     'flight_start_begin', 'flight:probe'), error='MULTI_FLIGHT_STAGE_NEEDS_THE_FLIGHT_RPCS')
    # A single-flight plan is untouched by the fence.
    c.psql(insert % (writer(F.T1), '', F.T1, 'reschedule', 'reschedule:probe'))
    # And the real single-flight RPC refuses as a whole on a flight plan.
    c.psql("BEGIN; SET LOCAL session_replication_role = replica;"
           " UPDATE public.tournaments SET status='RUNNING', current_level=12, started_at=now() WHERE id='%s';"
           " INSERT INTO public.engine_tournament_leases (tournament_id, instance_id, lease_generation, protocol_version, heartbeat_at)"
           " VALUES ('%s','engine-f','%s',2,clock_timestamp()); COMMIT;" % (MF2, MF2, F.LEASE))
    c.psql("SET ROLE service_role; SELECT public.fn_begin_stage_end('%s', '%s', 1, 12);" % (MF2, F.LEASE),
           error='MULTI_FLIGHT_STAGE_NEEDS_THE_FLIGHT_RPCS')
    assert c.val("SELECT state FROM public.tournament_stages WHERE tournament_id='%s' AND stage_no=1" % MF2) == 'planned'
    ok('the_single_flight_stage_rpcs_cannot_act_on_a_flight_plan', 'five receipt kinds and the live day-end RPC refused whole')

    # ---- continuation ----------------------------------------------------
    assert c.val("SELECT public.fn_can_continue_multi_flight('%s')" % MF2) == 't'
    assert c.val("SELECT public.fn_can_continue_multi_day('%s')" % MF2) == 'f'
    assert c.val("SELECT public.fn_can_continue_multi_flight('%s')" % F.T1) == 'f'
    revision = int(c.val("SELECT revision FROM public.platform_capabilities WHERE capability_id = 'tournament.multi_day.multi_flight'"))
    set_multi_flight(c, 'tested', revision)
    assert c.val("SELECT public.fn_can_continue_multi_flight('%s')" % MF2) == 't'
    assert seal_flights(c, MF4, flight_plan())['reason'] == 'capability_unavailable'
    ok('an_accepted_flight_event_keeps_its_continuation_after_withdrawal', 'single-flight continuation not widened')

    # ---- the operator door -----------------------------------------------
    set_multi_flight(c, 'deployed', revision + 1)
    door = "public.fn_operator_seal_flight_plan('%s', '%s'::jsonb)" % (MF4, json.dumps(flight_plan()))
    answer = V.as_user(c, 'f7000000-0000-4000-8000-0000000000f1', door)
    assert answer.get('reason') == 'not_authorised', answer
    V.as_user(c, V.OPERATOR, door, session=V.DEAD_SESSION, error='SESSION_REVOKED')
    c.psql("SET ROLE anon; SELECT %s;" % door, error='permission denied')
    answer = V.as_user(c, V.OPERATOR, door)
    assert answer['ok'] is True and answer['days'] == 2, answer
    assert V.as_user(c, V.OPERATOR, door)['replay'] is True
    c.psql("SET ROLE authenticated; SELECT public.fn_seal_tournament_flight_plan('%s', '{}'::jsonb);" % MF4,
           error='permission denied')
    ok('the_operator_door_seals_for_club_operators_only')

    # ---- single-flight badge unchanged -----------------------------------
    new_event(c, SF, name='Later Two Day')
    sealed = c.rpc("public.fn_seal_tournament_stage_plan('%s', '%s'::jsonb)" % (SF, json.dumps(single)))
    assert sealed['ok'] is True, sealed
    assert c.val("SELECT is_multi_day || ':' || total_days FROM public.tournaments WHERE id = '%s'" % SF) == 'true:2'
    c.psql("BEGIN; SELECT set_config('app.multi_day_stage_seal', '%s', true);"
           " UPDATE public.tournaments SET is_multi_day = true, total_days = 2 WHERE id = '%s'; COMMIT;" % (MF3, MF3),
           error='written only by a sealed stage plan')
    ok('the_single_flight_badge_and_the_unsealed_refusal_are_unchanged')


# ---------------------------------------------------------------------------
# Step 4 (20261217172635): flight end, flight bag, flight start, the merge.
# Scenario: flights 1A and 1B, then Day 2 and Day 3. 1A: six entries (one a
# horse), two bust, four bag. 1B: three fresh entries plus a 1A bust who
# re-enters in 1B's late registration; a qualified 1A player is refused a 1B
# entry; 1B ends with ONE survivor, who still qualifies. The merge seats five
# qualifiers and proves the sum of both flights' bags.
# ---------------------------------------------------------------------------
EV = 'a4000000-0000-4000-8000-000000000001'
LEASE_A = 'b4000000-0000-4000-8000-00000000000a'
LEASE_B = 'b4000000-0000-4000-8000-00000000000b'
F1_TABLES = ['d4000000-0000-4000-8000-000000000001', 'd4000000-0000-4000-8000-000000000002']
F2_TABLE = 'd4000000-0000-4000-8000-000000000003'
M_TABLE = 'd4000000-0000-4000-8000-000000000004'
A_USERS = ['e4000000-0000-4000-8000-00000000000%d' % i for i in range(1, 7)]
B_USERS = ['e4000000-0000-4000-8000-00000000001%d' % i for i in range(1, 4)]
EV_HORSE = A_USERS[5]
START = 10000
HAND = [3000000]


def lease(c, generation):
    c.psql("INSERT INTO public.engine_tournament_leases (tournament_id, instance_id, lease_generation, protocol_version, heartbeat_at)"
           " VALUES ('%s','engine-f','%s',2,clock_timestamp())"
           " ON CONFLICT (tournament_id) DO UPDATE SET lease_generation = EXCLUDED.lease_generation, heartbeat_at = clock_timestamp();"
           % (EV, generation))


def flight_writer():
    return writer(EV) + " SELECT set_config('app.multi_day_stage_custody', '%s', true);" % EV


def hand(c, table, written):
    HAND[0] += 1
    c.psql("INSERT INTO public.hand_atomic_commits (table_id, hand_number, hand_id, payload_hash, stack_result)"
           " VALUES ('%s', %d, gen_random_uuid(), repeat('b',64), '%s');"
           % (table, HAND[0], json.dumps({'success': True, 'written': written})))


def marks(c, tables):
    rows = c.psql("SELECT table_id, max(hand_number) FROM public.hand_atomic_commits WHERE table_id IN (%s) GROUP BY 1 ORDER BY 1;"
                  % ','.join("'%s'" % t for t in tables)).splitlines()
    return json.dumps([{'table_id': r.split('|')[0], 'last_hand_number': int(r.split('|')[1])} for r in rows])


def enter(c, user, stage, receipt_no, operation='entry', status_row=True, error=None, roster_status='registered'):
    """Stand-in for the funding door: one roster row (a fresh 'registered' row
    at the starting stack, or the existing row for a re-entry) and its funding
    receipt. The membership is written by the receipt's own trigger, and
    nothing here holds the stage custody marker."""
    sql = ['BEGIN;']
    if status_row:
        sql.append("INSERT INTO public.tournament_players (tournament_id, user_id, username, chips, status, club_id)"
                   " VALUES ('%s','%s','p',%d,'%s','%s')"
                   " ON CONFLICT (tournament_id, user_id) DO UPDATE SET status = EXCLUDED.status, chips = EXCLUDED.chips;"
                   % (EV, user, START, roster_status, CLUB))
    sql.append("INSERT INTO public.tournament_participant_funding_receipts (id, registration_id, tournament_id, user_id, operation,"
               " asset, amount, registration_snapshot, tournament_snapshot)"
               " SELECT '%s', p.id, p.tournament_id, p.user_id, '%s', 'chips', 0, '{}', '{}' FROM public.tournament_players p"
               " WHERE p.tournament_id = '%s' AND p.user_id = '%s';" % (receipt(500 + receipt_no), operation, EV, user))
    sql.append('COMMIT;')
    return c.psql('\n'.join(sql), error=error) if error else c.psql('\n'.join(sql))


def money_image(c):
    return c.val("SELECT prize_pool || ':' || total_rake || ':' || bounty_pool || ':' || COALESCE(guaranteed_prize, 0)"
                 " FROM public.tournaments WHERE id = '%s'" % EV)


def felt(c):
    return c.val("SELECT count(*) || ':' || COALESCE(sum(s.stack), 0)::bigint FROM public.table_seats s"
                 " JOIN public.tables t ON t.id = s.table_id WHERE t.tournament_id = '%s' AND s.left_at IS NULL" % EV)


def bust(c, user):
    c.psql("BEGIN; %s UPDATE public.table_seats s SET stack = 0, left_at = now() FROM public.tables t"
           " WHERE t.id = s.table_id AND t.tournament_id = '%s' AND s.user_id = '%s' AND s.left_at IS NULL;"
           " UPDATE public.tournament_players SET status = 'eliminated', chips = 0, table_id = NULL, seat_number = NULL"
           " WHERE tournament_id = '%s' AND user_id = '%s'; COMMIT;" % (flight_writer(), EV, user, EV, user))


def stage_states(c):
    return c.val("SELECT string_agg(stage_no || '=' || state, ',' ORDER BY stage_no) FROM public.tournament_stages"
                 " WHERE tournament_id = '%s'" % EV)


def set_due(c, stage):
    c.psql("BEGIN; %s UPDATE public.tournament_stages SET scheduled_start_utc = clock_timestamp() - interval '1 second'"
           " WHERE tournament_id = '%s' AND stage_no = %d; COMMIT;" % (writer(EV), EV, stage))


def run_custody(c):
    ok = F.ok
    source = (MIG / CUSTODY).read_text()
    c.psql("CREATE TABLE IF NOT EXISTS public.profiles (id uuid PRIMARY KEY, is_horse boolean DEFAULT false);"
           # Read by the production freeze guard on every roster insert.
           " ALTER TABLE public.tournament_players ADD COLUMN IF NOT EXISTS is_satellite_qualifier boolean DEFAULT false,"
           " ADD COLUMN IF NOT EXISTS source_satellite_id uuid;")
    c.psql("INSERT INTO public.profiles (id, is_horse) VALUES ('%s', true) ON CONFLICT DO NOTHING;" % EV_HORSE)
    fence_before = c.val("SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.fn_multi_flight_receipts_need_the_flight_rpcs()'::regprocedure")
    c.psql(source.replace("AND p.capability_id = 'tournament.multi_day.multi_flight')\n     AND current_setting", "AND p.capability_id = 'x')\n     AND current_setting", 1),
           error='MULTI_FLIGHT_FENCE_SOURCE_CHANGED')
    assert c.val("SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.fn_multi_flight_receipts_need_the_flight_rpcs()'::regprocedure") == fence_before
    c.psql(source)
    proofs = re.findall(r'^-- @live-proof: (.+?)\s*$', source, re.M)
    assert len(proofs) == 3, proofs
    for proof in proofs:
        assert c.val('SELECT (%s)::text' % proof) == 'true', proof
    c.psql(source, error='MULTI_FLIGHT_CUSTODY_NAME_TAKEN')
    ok('custody_installs_over_this_lanes_fence_only', '%d proofs; fence drift and a second install refused' % len(proofs))


def run_door(c):
    """20261217173915 and 20261217174003 over the six production bodies."""
    ok = F.ok
    funding = (MIG / FUNDING).read_text()
    table = re.search(r'^CREATE TABLE public\.tournament_participant_funding_receipts \(.*?^\);', funding, re.S | re.M).group(0)
    c.psql(table)
    captured = json.loads(PREIMAGES.read_text())['functions']
    # Stand-ins for the dependencies the six bodies call at run time and this
    # fixture does not otherwise hold; each answers the one input it reads.
    c.psql("""
CREATE TABLE IF NOT EXISTS public.harness_entry_window (tournament_id uuid PRIMARY KEY, late_open boolean, rebuy_open boolean);
CREATE OR REPLACE FUNCTION public.fn_tournament_late_registration_open(p uuid) RETURNS boolean LANGUAGE sql STABLE AS
  $$ SELECT COALESCE((SELECT late_open FROM public.harness_entry_window WHERE tournament_id = p), false) $$;
CREATE OR REPLACE FUNCTION public.fn_ca_tournament_rebuy_window(p uuid) RETURNS jsonb LANGUAGE sql STABLE AS
  $$ SELECT jsonb_build_object('open', COALESCE((SELECT rebuy_open FROM public.harness_entry_window WHERE tournament_id = p), false)) $$;
CREATE OR REPLACE FUNCTION public.fn_ca_share_tournament_lane_for_tables(p uuid, a uuid, b uuid) RETURNS void LANGUAGE sql AS $$ SELECT $$;
CREATE OR REPLACE FUNCTION public.fn_finalize_tournament_entry_pool_locked(p uuid, s text, m text) RETURNS jsonb LANGUAGE sql AS
  $$ SELECT jsonb_build_object('ok', true, 'entry_closed', true, 'finalized', true, 'stub', 'finalize') $$;
ALTER TABLE public.tournaments ADD COLUMN IF NOT EXISTS late_reg_mins integer;
-- Row types the captured ticket door declares (never executed here).
CREATE TABLE IF NOT EXISTS public.tournament_tickets (id uuid PRIMARY KEY, status text);
CREATE TABLE IF NOT EXISTS public.tournament_escrow (tournament_id uuid PRIMARY KEY);
""")
    # Production registers these two money functions (read 2026-12-17).
    c.psql("INSERT INTO public.ca_money_rpc_registry (proname, status, notes) VALUES"
           " ('fn_ca_process_tournament_chip_purchase_money_v1', 'system', 'production row'),"
           " ('fn_ca_register_for_tournament_with_ticket_for', 'approved', 'production row') ON CONFLICT DO NOTHING;")
    # The door replaces two pinned buy-in layers of the heads-up rematch, so it
    # re-derives the copies and then requires the settlement lane doctrine. The
    # real re-derive is proved in test-heads-up-rematch-concurrency-postgres.py
    # and on production's schema by the window rehearsal; here each stand-in
    # records that it ran, in order, inside the door's own transaction.
    c.psql("""
CREATE SCHEMA IF NOT EXISTS smarter_private;
CREATE TABLE IF NOT EXISTS public.harness_door_calls (n bigserial PRIMARY KEY, call text NOT NULL);
CREATE TABLE IF NOT EXISTS public.harness_lane_doctrine (ok boolean NOT NULL);
INSERT INTO public.harness_lane_doctrine VALUES (true);
CREATE OR REPLACE FUNCTION smarter_private.heads_up_rematch_rederive() RETURNS jsonb LANGUAGE sql AS
  $$ INSERT INTO public.harness_door_calls(call) VALUES ('rederive') RETURNING jsonb_build_object('ok', true, 'repinned', '[]'::jsonb) $$;
CREATE OR REPLACE FUNCTION public.fn_ca_settlement_lane_doctrine() RETURNS jsonb LANGUAGE sql AS
  $$ INSERT INTO public.harness_door_calls(call) SELECT 'doctrine' RETURNING
       jsonb_build_object('ok', (SELECT ok FROM public.harness_lane_doctrine), 'violations', '["harness"]'::jsonb) $$;
""")
    def door_calls():
        return c.val("SELECT COALESCE(string_agg(call, ',' ORDER BY n), '') FROM public.harness_door_calls")
    for sig, entry in sorted(captured.items()):
        c.psql(entry['definition'])
        got = c.val("SELECT md5(prosrc) FROM pg_proc WHERE oid = '%s'::regprocedure" % sig)
        assert got == entry['md5_prosrc'], (sig, got)
    def prosrc(sig):
        return bytes.fromhex(c.val("SELECT encode(convert_to(prosrc, 'UTF8'), 'hex') FROM pg_proc WHERE oid = '%s'::regprocedure" % sig)).decode()
    before = {sig: prosrc(sig) for sig in captured}
    source = (MIG / DOOR).read_text()
    c.psql(source.replace("'f47f31f21f90c81ee9cf4648de7f16c8'", "'changed'"), error='MULTI_FLIGHT_DOOR_SOURCE_CHANGED')
    for sig in captured:
        assert prosrc(sig) == before[sig], sig
    assert c.val("SELECT to_regprocedure('public.fn_flight_registration_open(uuid)') IS NULL") == 't'
    assert door_calls() == '', 'a drifted body is refused before the rematch is touched'
    # A doctrine violation after the re-derive refuses the whole door.
    c.psql("UPDATE public.harness_lane_doctrine SET ok = false")
    c.psql(source, error='MULTI_FLIGHT_DOOR_LANE_DOCTRINE')
    for sig in captured:
        assert prosrc(sig) == before[sig], sig
    assert c.val("SELECT to_regprocedure('public.fn_flight_registration_open(uuid)') IS NULL") == 't'
    assert door_calls() == '', 'the refused door rolled back its re-derive'
    c.psql("UPDATE public.harness_lane_doctrine SET ok = true")
    c.psql(source)
    assert door_calls() == 'rederive,doctrine', door_calls()
    # Byte-for-byte: each body differs from production by its one replacement.
    olds = re.findall(r'\$o\$(.*?)\$o\$', source, re.S)
    news = re.findall(r'\$n\$(.*?)\$n\$', source, re.S)
    sigs = re.findall(r"\('(public\.[^']+\))',\n     '[0-9a-f]{32}'", source)
    assert len(olds) == len(news) == len(sigs) == 6, (len(olds), len(news), len(sigs))
    for sig, old, new in zip(sigs, olds, news):
        after = prosrc(sig)
        assert before[sig].count(old) == 1 and after == before[sig].replace(old, new), sig
    c.psql(source, error='MULTI_FLIGHT_DOOR_NAME_TAKEN')
    assert door_calls() == 'rederive,doctrine', 'a refused re-run re-derives nothing'
    trigger = (MIG / RECEIPT_TRIGGER).read_text()
    assert re.search(r'^-- @install-window: daily-maintenance$', trigger, re.M)
    # Until the trigger exists, no later flight is ever open.
    assert c.val("SELECT public.fn_flight_registration_open('%s')" % MF2) == 'f'
    c.psql(trigger)
    c.psql(trigger, error='MULTI_FLIGHT_RECEIPT_TRIGGER_NAME_TAKEN')
    for name in (DOOR, RECEIPT_TRIGGER):
        for proof in re.findall(r'^-- @live-proof: (.+?)\s*$', (MIG / name).read_text(), re.M):
            assert c.val('SELECT (%s)::text' % proof) == 'true', (name, proof)
    # Every other event: the helpers answer as if they did not exist.
    for event in (F.T1, F.T2, F.T3, SF):
        assert c.val("SELECT public.fn_flight_registration_open('%s') || ':' || COALESCE(public.fn_flight_entry_stage('%s')::text, '-')"
                     " || ':' || public.fn_multi_flight_entry_period_pending('%s')" % (event, event, event)) == 'false:-:false', event
    ok('the_door_patches_six_production_bodies_by_one_replacement_each',
       'drift refused with nothing changed; every other event answers exactly as before; trigger only in the daily window')
    ok('the_door_rederives_the_rematch_then_requires_the_lane_doctrine',
       'one re-derive then one doctrine read inside the door; a doctrine violation rolls the whole door back')


def run_flight_scenario(c):
    ok = F.ok
    # ---- seal and flight 1A (the ordinary launch, stood in) ----------------
    c.psql("INSERT INTO public.tournaments (id, name, club_id, status, tournament_type, variant, start_time, late_reg_levels,"
           " rebuy_levels, addon_levels, starting_chips, prize_pool, total_rake, bounty_pool)"
           " VALUES ('%s', 'Flights Main', '%s', 'REGISTERING', 'MTT', 'nlh', now() + interval '1 hour', 4, 0, 0, %d, 900, 90, 0);"
           % (EV, CLUB, START))
    plan = flight_plan(flights=2, days=2)
    assert seal_flights(c, EV, plan)['ok'] is True
    for i, user in enumerate(A_USERS):
        enter(c, user, 1, i)
    assert c.val("SELECT count(*) || ':' || bool_and(state = 'registered' AND flight_stage_no = 1) FROM public.tournament_flight_memberships"
                 " WHERE tournament_id = '%s'" % EV) == '6:true'
    # A rebuy or add-on receipt is not an entry: no membership.
    c.psql("INSERT INTO public.tournament_participant_funding_receipts (registration_id, tournament_id, user_id, operation, asset, amount,"
           " registration_snapshot, tournament_snapshot) SELECT p.id, p.tournament_id, p.user_id, 'rebuy', 'chips', 0, '{}', '{}'"
           " FROM public.tournament_players p WHERE p.tournament_id = '%s' AND p.user_id = '%s';" % (EV, A_USERS[1]))
    assert c.val("SELECT count(*) FROM public.tournament_flight_memberships WHERE tournament_id = '%s'" % EV) == '6'
    money = money_image(c)
    sql = ["BEGIN;", "SET LOCAL session_replication_role = replica;",
           "UPDATE public.tournaments SET status='RUNNING', started_at=now(), current_level=12,"
           " blind_level_state='{\"index\":12,\"small_blind\":300,\"big_blind\":600,\"ante\":600}' WHERE id='%s';" % EV]
    for tid in F1_TABLES:
        sql.append("INSERT INTO public.tables (id, tournament_id, club_id, status, current_players) VALUES ('%s','%s','%s','running',3);" % (tid, EV, CLUB))
    for i, user in enumerate(A_USERS):
        table = F1_TABLES[i // 3]
        sql.append("UPDATE public.tournament_players SET status='playing', table_id='%s', seat_number=%d WHERE tournament_id='%s' AND user_id='%s';"
                   % (table, i % 3 + 1, EV, user))
        sql.append("INSERT INTO public.table_seats (table_id, seat_number, user_id, stack, status, horse_id, club_id)"
                   " VALUES ('%s',%d,'%s',%d,'active',%s,'%s');" % (table, i % 3 + 1, user, START,
                                                                    ("'%s'" % user) if user == EV_HORSE else 'NULL', CLUB))
        # The ordinary launch never touches a membership: it stays 'registered'
        # and the flight bag reads the seated roster row as the witness.
    sql.append("COMMIT;")
    c.psql('\n'.join(sql))
    lease(c, LEASE_A)
    # Play: A0 and A3 bust, chips flow to the others; every stack is an accepted hand.
    bust(c, A_USERS[0])
    bust(c, A_USERS[3])
    stacks = {A_USERS[1]: 18000, A_USERS[2]: 7000, A_USERS[4]: 12000, A_USERS[5]: 23000}
    c.psql("BEGIN; %s %s COMMIT;" % (flight_writer(), ' '.join(
        "UPDATE public.table_seats SET stack = %d WHERE user_id = '%s' AND left_at IS NULL;" % (v, u) for u, v in stacks.items())))
    hand(c, F1_TABLES[0], {A_USERS[1]: 18000, A_USERS[2]: 7000})
    hand(c, F1_TABLES[1], {A_USERS[4]: 12000, A_USERS[5]: 23000})
    assert felt(c) == '4:60000'

    # A player with a live entry cannot buy a second one: the whole purchase aborts.
    enter(c, A_USERS[1], 2, 90, status_row=False, error='MULTI_FLIGHT_ONE_LIVE_ENTRY')
    assert c.val("SELECT count(*) FROM public.tournament_participant_funding_receipts WHERE id = '%s'" % receipt(590)) == '0'
    assert c.val("SELECT public.fn_flight_entry_stage('%s') || ':' || public.fn_multi_flight_entry_period_pending('%s')" % (EV, EV)) == '1:true'
    c.psql("INSERT INTO public.harness_entry_window VALUES ('%s', false, false);" % EV)
    assert c.val("SELECT public.fn_ca_guarantee_entry_period_ended('%s')" % EV) == 'f'
    assert c.rpc("public.fn_close_tournament_entry_window('%s','harness')" % EV)['reason'] == 'later_flight_pending'

    # ---- flight 1A ends and bags --------------------------------------------
    assert c.rpc("public.fn_begin_flight_end('%s','%s',1,11)" % (EV, LEASE_A))['reason'] == 'level_mismatch'
    assert c.rpc("public.fn_begin_flight_end('%s','%s',1,12)" % (EV, LEASE_A))['ok'] is True
    assert c.rpc("public.fn_begin_flight_end('%s','%s',1,12)" % (EV, LEASE_A))['replay'] is True
    c.psql("INSERT INTO public.hand_state_snapshots (table_id, hand_number, is_complete) VALUES ('%s', 7, false);" % F1_TABLES[0])
    assert c.rpc("public.fn_bag_flight('%s','%s',1,'%s'::jsonb)" % (EV, LEASE_A, marks(c, F1_TABLES)))['reason'] == 'hand_in_flight'
    c.psql("UPDATE public.hand_state_snapshots SET is_complete = true WHERE table_id = '%s';" % F1_TABLES[0])
    # The single-flight whole-roster bag still refuses a flight plan whole.
    c.psql("SET ROLE service_role; SELECT public.fn_bag_tournament_stage('%s','%s',1,'%s'::jsonb);" % (EV, LEASE_A, marks(c, F1_TABLES)),
           error='MULTI_FLIGHT_STAGE_NEEDS_THE_FLIGHT_RPCS')
    bag1 = c.rpc("public.fn_bag_flight('%s','%s',1,'%s'::jsonb)" % (EV, LEASE_A, marks(c, F1_TABLES)))
    assert bag1['ok'] is True and bag1['players'] == 4 and bag1['total_chips'] == 60000 and bag1['eliminated_closed'] == 2, bag1
    assert bag1['merge_stage_no'] == 3
    assert c.rpc("public.fn_bag_flight('%s','%s',1,'[]'::jsonb)" % (EV, LEASE_A))['replay'] is True
    assert stage_states(c) == '1=bagged,2=registering,3=planned,4=planned', stage_states(c)
    assert c.val("SELECT status FROM public.tournaments WHERE id = '%s'" % EV) == 'BAGGED'
    assert felt(c) == '0:0'
    assert c.val("SELECT string_agg(state || count, ',' ORDER BY state) FROM (SELECT state, count(*) FROM public.tournament_flight_memberships"
                 " WHERE tournament_id = '%s' AND flight_stage_no = 1 GROUP BY 1) x" % EV) == 'eliminated2,qualified4'
    assert c.val("SELECT count(*) || ':' || sum(stack)::bigint || ':' || bool_and(target_stage_no = 3) FROM public.tournament_qualification_entitlements"
                 " WHERE tournament_id = '%s'" % EV) == '4:60000:true'
    assert c.val("SELECT seat_horse_id FROM public.tournament_stage_bags WHERE tournament_id = '%s' AND user_id = '%s'" % (EV, EV_HORSE)) == EV_HORSE
    assert money_image(c) == money
    ok('flight_1a_bags_only_its_field_into_entitlements_for_the_merge',
       '4 of 6 qualify with 60,000 chips; busts closed; horse bagged like a human; money untouched')

    # ---- registration for 1B while BAGGED -----------------------------------
    assert c.val("SELECT public.fn_flight_registration_open('%s') || ':' || public.fn_flight_entry_stage('%s')" % (EV, EV)) == 'true:2'
    enter(c, A_USERS[2], 2, 91, status_row=False, error='MULTI_FLIGHT_ONE_LIVE_ENTRY')
    for i, user in enumerate(B_USERS):
        enter(c, user, 2, 10 + i)
    assert c.val("SELECT count(*) FROM public.tournament_flight_memberships WHERE tournament_id = '%s' AND flight_stage_no = 2"
                 " AND state = 'registered'" % EV) == '3'
    # The fence still refuses any other roster write while BAGGED.
    c.psql("INSERT INTO public.tournament_players (tournament_id, user_id, username, chips, status) VALUES ('%s', gen_random_uuid(), 'x', 0, 'playing');" % EV,
           error='TOURNAMENT_BAGGED_CUSTODY')
    c.psql("UPDATE public.tournament_players SET chips = 5 WHERE tournament_id = '%s' AND user_id = '%s';" % (EV, A_USERS[1]),
           error='TOURNAMENT_BAGGED_CUSTODY')
    ok('a_qualifier_is_refused_a_second_flight_and_bagged_stacks_stay_fenced')

    # ---- flight 1B starts (restart: a successor lease adopts the start) -----
    level1 = json.dumps({'index': 1, 'small_blind': 50, 'big_blind': 100, 'ante': 0, 'duration_ms': 1200000})
    START_ID = 'c4000000-0000-4000-8000-000000000001'
    begin = "public.fn_begin_flight_start('%s',2,'%s',1,'%s','%s'::jsonb)"
    assert c.rpc(begin % (EV, START_ID, LEASE_A, level1))['reason'] == 'not_due'
    set_due(c, 2)
    assert c.rpc(begin % (EV, START_ID, LEASE_A, level1.replace('"index": 1', '"index": 13')))['reason'] == 'first_level_invalid'
    started = c.rpc(begin % (EV, START_ID, LEASE_A, level1))
    assert started['ok'] is True and started['entries'] == 3, started
    lease(c, LEASE_B)
    adopted = c.rpc(begin % (EV, START_ID, LEASE_B, level1))
    assert adopted['replay'] is True and adopted['adopted'] is True
    c.psql("BEGIN; SET LOCAL session_replication_role = replica; INSERT INTO public.tables (id, tournament_id, club_id, status, current_players)"
           " VALUES ('%s','%s','%s','waiting',0); COMMIT;" % (F2_TABLE, EV, CLUB))
    members = dict(row.split('|') for row in c.psql(
        "SELECT user_id, id FROM public.tournament_flight_memberships WHERE tournament_id = '%s' AND flight_stage_no = 2" % EV).splitlines())
    seat = "public.fn_seat_flight_entry('%s','%s','%s','%s','%s',%d)"
    assert c.rpc(seat % (EV, START_ID, LEASE_A, members[B_USERS[0]], F2_TABLE, 1))['reason'] == 'lease_lost'
    for i, user in enumerate(B_USERS):
        assert c.rpc(seat % (EV, START_ID, LEASE_B, members[user], F2_TABLE, i + 1))['ok'] is True
    assert c.rpc(seat % (EV, START_ID, LEASE_B, members[B_USERS[0]], F2_TABLE, 1))['replay'] is True
    assert c.rpc(seat % (EV, START_ID, LEASE_B, members[B_USERS[0]], F2_TABLE, 5))['reason'] == 'membership_already_seated'
    assert felt(c) == '3:30000'
    done = c.rpc("public.fn_complete_flight_start('%s','%s','%s')" % (EV, START_ID, LEASE_B))
    assert done['ok'] is True and done['total_chips'] == 30000 and done['players'] == 3, done
    assert c.rpc("public.fn_complete_flight_start('%s','%s','%s')" % (EV, START_ID, LEASE_B))['replay'] is True
    assert c.val("SELECT status || ':' || current_level FROM public.tournaments WHERE id = '%s'" % EV) == 'RUNNING:1'
    assert stage_states(c) == '1=bagged,2=running,3=planned,4=planned', stage_states(c)
    assert money_image(c) == money
    ok('flight_1b_starts_from_its_registrants_only_with_the_mint_check',
       '3 x 10,000 on the felt; successor lease adopted; replays answered; money untouched')

    # ---- late re-entry into 1B of a 1A bust (seat stood in) ----------------
    c.psql("BEGIN; %s SELECT public.fn_ca_lock_settlement_lane_for_tournament('%s', NULL);"
           " INSERT INTO public.table_seats (table_id, seat_number, user_id, stack, status, club_id) VALUES ('%s',4,'%s',%d,'active','%s');"
           " UPDATE public.tournament_players SET status='playing', chips=%d, table_id='%s', seat_number=4 WHERE tournament_id='%s' AND user_id='%s';"
           " INSERT INTO public.tournament_participant_funding_receipts (id, registration_id, tournament_id, user_id, operation, asset, amount,"
           " registration_snapshot, tournament_snapshot) SELECT '%s', p.id, p.tournament_id, p.user_id, 'reentry', 'chips', 0, '{}', '{}'"
           " FROM public.tournament_players p WHERE p.tournament_id = '%s' AND p.user_id = '%s';"
           " COMMIT;" % (flight_writer(), EV, F2_TABLE, A_USERS[0], START, CLUB, START, F2_TABLE, EV, A_USERS[0], receipt(520), EV, A_USERS[0]))
    assert c.val("SELECT state FROM public.tournament_flight_memberships WHERE funding_receipt_id = '%s'" % receipt(520)) == 'playing'
    assert c.val("SELECT public.fn_multi_flight_entry_period_pending('%s') || ':' || public.fn_ca_guarantee_entry_period_ended('%s')" % (EV, EV)) == 'false:true'
    assert c.rpc("public.fn_close_tournament_entry_window('%s','harness')" % EV)['stub'] == 'finalize'
    # 1B plays down to ONE survivor, who holds all 40,000.
    for user in (B_USERS[0], B_USERS[1], A_USERS[0]):
        bust(c, user)
    c.psql("BEGIN; %s UPDATE public.table_seats SET stack = 40000 WHERE user_id = '%s' AND left_at IS NULL; COMMIT;" % (flight_writer(), B_USERS[2]))
    hand(c, F2_TABLE, {B_USERS[2]: 40000})
    c.psql("UPDATE public.tournaments SET current_level = 12 WHERE id = '%s';" % EV)
    assert c.rpc("public.fn_begin_flight_end('%s','%s',2,12)" % (EV, LEASE_B))['ok'] is True
    bag2 = c.rpc("public.fn_bag_flight('%s','%s',2,'%s'::jsonb)" % (EV, LEASE_B, marks(c, [F2_TABLE])))
    assert bag2['ok'] is True and bag2['players'] == 1 and bag2['total_chips'] == 40000 and bag2['eliminated_closed'] == 3, bag2
    assert stage_states(c) == '1=bagged,2=bagged,3=scheduled,4=planned', stage_states(c)
    assert c.val("SELECT count(*) FROM public.tournament_flight_memberships WHERE tournament_id = '%s' AND user_id = '%s'" % (EV, A_USERS[0])) == '2'
    ok('a_flight_with_one_survivor_still_qualifies_and_a_bust_re_enters_a_later_flight',
       'single survivor 40,000; 1A bust re-entered 1B and busted again; two memberships, never two live')

    # ---- the merge -----------------------------------------------------------
    level13 = json.dumps({'index': 13, 'small_blind': 400, 'big_blind': 800, 'ante': 800, 'duration_ms': 1200000})
    RESUME = 'c4000000-0000-4000-8000-000000000002'
    merge = "public.fn_begin_merge_resume('%s',3,'%s',1,'%s','%s'::jsonb)"
    set_due(c, 3)
    # The single-flight resume would seat only the last flight's view; refused whole.
    c.psql("SET ROLE service_role; SELECT public.fn_begin_stage_resume('%s',3,'%s',1,'%s','%s'::jsonb);" % (EV, RESUME, LEASE_B, level13),
           error='MULTI_FLIGHT_STAGE_NEEDS_THE_FLIGHT_RPCS')
    assert c.rpc(merge % (EV, RESUME, LEASE_B, level1))['reason'] == 'first_level_invalid'
    assert c.rpc(merge % (EV, RESUME, LEASE_B, level13))['ok'] is True
    c.psql("BEGIN; SET LOCAL session_replication_role = replica; INSERT INTO public.tables (id, tournament_id, club_id, status, current_players)"
           " VALUES ('%s','%s','%s','waiting',0); COMMIT;" % (M_TABLE, EV, CLUB))
    ents = c.psql("SELECT id FROM public.tournament_qualification_entitlements WHERE tournament_id = '%s' ORDER BY user_id" % EV).splitlines()
    assert len(ents) == 5
    assert c.rpc("public.fn_complete_merge_resume('%s','%s','%s')" % (EV, RESUME, LEASE_B))['reason'] == 'unseated_entitlements'
    for i, ent in enumerate(ents):
        seated = c.rpc("public.fn_seat_stage_entitlement('%s','%s','%s','%s','%s',%d)" % (EV, RESUME, LEASE_B, ent, M_TABLE, i + 1))
        assert seated['ok'] is True, seated
    assert felt(c) == '5:100000'
    merged = c.rpc("public.fn_complete_merge_resume('%s','%s','%s')" % (EV, RESUME, LEASE_B))
    assert merged['ok'] is True and merged['players'] == 5 and merged['total_chips'] == 100000, merged
    assert c.rpc("public.fn_complete_merge_resume('%s','%s','%s')" % (EV, RESUME, LEASE_B))['replay'] is True
    assert stage_states(c) == '1=closed,2=closed,3=running,4=planned', stage_states(c)
    assert c.val("SELECT status || ':' || current_level FROM public.tournaments WHERE id = '%s'" % EV) == 'RUNNING:13'
    assert c.val("SELECT horse_id FROM public.table_seats WHERE table_id = '%s' AND user_id = '%s' AND left_at IS NULL" % (M_TABLE, EV_HORSE)) == EV_HORSE
    assert money_image(c) == money
    # No late registration into the merge day: the receipt aborts the purchase.
    enter(c, 'e4000000-0000-4000-8000-0000000000f9', 3, 99, error='MULTI_FLIGHT_NO_FLIGHT_TAKES_ENTRIES')
    assert c.val("SELECT count(*) FROM public.tournament_players WHERE tournament_id = '%s' AND user_id = 'e4000000-0000-4000-8000-0000000000f9'" % EV) == '0'
    ok('the_merge_seats_every_qualifier_and_proves_the_sum_of_every_flight_bag',
       '1A 60,000 + 1B 40,000 = 100,000 on the felt, mirror and entitlements; flights closed; money untouched')

    # ---- from the merge on, the whole-roster day RPCs apply -----------------
    c.psql("UPDATE public.tournaments SET current_level = 20 WHERE id = '%s';" % EV)
    assert c.rpc("public.fn_begin_stage_end('%s','%s',3,20)" % (EV, LEASE_B))['ok'] is True
    assert c.val("SELECT state FROM public.tournament_stages WHERE tournament_id = '%s' AND stage_no = 3" % EV) == 'day_ending'
    ok('after_the_merge_the_single_flight_day_rpcs_run_the_one_field', 'Day 2 end admitted by the fence')

EV3 = 'a5000000-0000-4000-8000-000000000001'
EV3_TABLE = 'd5000000-0000-4000-8000-000000000001'
C_USERS = ['e5000000-0000-4000-8000-00000000000%d' % i for i in range(1, 4)]
LEASE_C = 'b5000000-0000-4000-8000-00000000000c'


def run_gaps(c):
    ok = F.ok
    source = (MIG / GAPS).read_text()
    def prosrc(sig):
        return bytes.fromhex(c.val("SELECT encode(convert_to(prosrc, 'UTF8'), 'hex') FROM pg_proc WHERE oid = '%s'::regprocedure" % sig)).decode()
    sigs = sorted(set(re.findall(r"\(\d, '(public\.[^']+\))'", source)))
    assert len(sigs) == 5, sigs
    before = {sig: prosrc(sig) for sig in sigs}
    c.psql(source.replace("'935b9d81376bc4e919f02ecb6bb2fbfc'", "'changed'"), error='MULTI_FLIGHT_GAPS_SOURCE_CHANGED')
    assert all(prosrc(sig) == before[sig] for sig in sigs)
    c.psql(source)
    # Byte-for-byte: each body is its pinned image with exactly its replacement(s).
    rows = re.findall(r"\(\d, '(public\.[^']+\))',\n     (?:'[0-9a-f]{32}'|NULL),\n     \$o\$(.*?)\$o\$,\n     \$n\$(.*?)\$n\$\)", source, re.S)
    assert len(rows) == 6, len(rows)
    expected = dict(before)
    for sig, old, new in rows:
        assert expected[sig].count(old) == 1, sig
        expected[sig] = expected[sig].replace(old, new)
    for sig in sigs:
        assert prosrc(sig) == expected[sig], sig
    for proof in re.findall(r'^-- @live-proof: (.+?)\s*$', source, re.M):
        assert c.val('SELECT (%s)::text' % proof) == 'true', proof
    c.psql(source, error='MULTI_FLIGHT_GAPS_NAME_TAKEN')
    for event in (F.T1, F.T2, SF):
        assert c.val("SELECT public.fn_flight_purchase_count('%s', '%s', 'reentry', 2)" % (event, A_USERS[0])) == '2'
    ok('the_gaps_patch_five_bodies_by_their_replacements_only', 'drift refused with nothing changed; other events keep their event-wide counts')

    # ---- the flight seal refuses an add-on event --------------------------
    c.psql("INSERT INTO public.tournaments (id, name, club_id, status, tournament_type, variant, start_time, late_reg_levels,"
           " rebuy_levels, addon_levels, add_on_available, starting_chips)"
           " VALUES ('a5000000-0000-4000-8000-0000000000ad', 'Addon Flights', '%s', 'REGISTERING', 'MTT', 'nlh', now() + interval '1 hour',"
           " 2, 0, 1, true, %d);" % (CLUB, START))
    assert seal_flights(c, 'a5000000-0000-4000-8000-0000000000ad', flight_plan())['reason'] == 'addon_not_offered_for_flights'
    ok('the_flight_seal_refuses_an_add_on_event')

    # ---- a decided flight bags early --------------------------------------
    c.psql("INSERT INTO public.tournaments (id, name, club_id, status, tournament_type, variant, start_time, late_reg_levels,"
           " rebuy_levels, addon_levels, starting_chips) VALUES ('%s', 'Early', '%s', 'REGISTERING', 'MTT', 'nlh',"
           " now() + interval '1 hour', 4, 0, 0, %d);" % (EV3, CLUB, START))
    assert seal_flights(c, EV3, flight_plan())['ok'] is True
    for i, user in enumerate(C_USERS):
        c.psql("BEGIN; INSERT INTO public.tournament_players (tournament_id, user_id, username, chips, status, club_id)"
               " VALUES ('%s','%s','p',%d,'registered','%s');"
               " INSERT INTO public.tournament_participant_funding_receipts (registration_id, tournament_id, user_id, operation, asset, amount,"
               " registration_snapshot, tournament_snapshot) SELECT p.id, p.tournament_id, p.user_id, 'entry', 'chips', 0, '{}', '{}'"
               " FROM public.tournament_players p WHERE p.tournament_id = '%s' AND p.user_id = '%s'; COMMIT;"
               % (EV3, user, START, CLUB, EV3, user))
    sql = ["BEGIN;", "SET LOCAL session_replication_role = replica;",
           "UPDATE public.tournaments SET status='RUNNING', started_at=now(), current_level=5,"
           " blind_level_state='{\"index\":5,\"small_blind\":100,\"big_blind\":200,\"ante\":0}' WHERE id='%s';" % EV3,
           "INSERT INTO public.tables (id, tournament_id, club_id, status, current_players) VALUES ('%s','%s','%s','running',3);" % (EV3_TABLE, EV3, CLUB)]
    for i, user in enumerate(C_USERS):
        sql.append("UPDATE public.tournament_players SET status='playing', table_id='%s', seat_number=%d WHERE tournament_id='%s' AND user_id='%s';"
                   % (EV3_TABLE, i + 1, EV3, user))
        sql.append("INSERT INTO public.table_seats (table_id, seat_number, user_id, stack, status, club_id) VALUES ('%s',%d,'%s',%d,'active','%s');"
                   % (EV3_TABLE, i + 1, user, START, CLUB))
    sql.append("INSERT INTO public.engine_tournament_leases (tournament_id, instance_id, lease_generation, protocol_version, heartbeat_at)"
               " VALUES ('%s','engine-c','%s',2,clock_timestamp());" % (EV3, LEASE_C))
    sql.append("COMMIT;")
    c.psql('\n'.join(sql))
    # Per-flight purchases: two rebuy receipts in flight 1 count 2 for this flight.
    c.psql("INSERT INTO public.tournament_participant_funding_receipts (registration_id, tournament_id, user_id, operation, asset, amount,"
           " registration_snapshot, tournament_snapshot) SELECT p.id, p.tournament_id, p.user_id, 'rebuy', 'chips', 0, '{}', '{}'"
           " FROM public.tournament_players p, generate_series(1, 2) WHERE p.tournament_id = '%s' AND p.user_id = '%s';" % (EV3, C_USERS[2]))
    assert c.val("SELECT public.fn_flight_purchase_count('%s', '%s', 'rebuy', 7)" % (EV3, C_USERS[2])) == '2'
    assert c.val("SELECT public.fn_flight_purchase_count('%s', '%s', 'rebuy', 7)" % (EV3, C_USERS[0])) == '0'
    for user in C_USERS[:2]:
        c.psql("BEGIN; SELECT set_config('app.multi_day_stage_custody', '%s', true);"
               " UPDATE public.table_seats SET stack = 0, left_at = now() WHERE table_id = '%s' AND user_id = '%s';"
               " UPDATE public.tournament_players SET status = 'eliminated', chips = 0, table_id = NULL, seat_number = NULL"
               " WHERE tournament_id = '%s' AND user_id = '%s'; COMMIT;" % (EV3, EV3_TABLE, user, EV3, user))
    c.psql("UPDATE public.table_seats SET stack = 30000 WHERE table_id = '%s' AND user_id = '%s';" % (EV3_TABLE, C_USERS[2]))
    hand(c, EV3_TABLE, {C_USERS[2]: 30000})
    c.psql("INSERT INTO public.harness_entry_window VALUES ('%s', true, false);" % EV3)
    assert c.rpc("public.fn_begin_flight_end('%s','%s',1,5)" % (EV3, LEASE_C))['reason'] == 'level_mismatch'
    c.psql("UPDATE public.harness_entry_window SET late_open = false WHERE tournament_id = '%s';" % EV3)
    assert c.rpc("public.fn_begin_flight_end('%s','%s',1,4)" % (EV3, LEASE_C))['reason'] == 'level_mismatch'
    assert c.rpc("public.fn_begin_flight_end('%s','%s',1,5)" % (EV3, LEASE_C))['ok'] is True
    bag = c.rpc("public.fn_bag_flight('%s','%s',1,'%s'::jsonb)" % (EV3, LEASE_C, marks(c, [EV3_TABLE])))
    assert bag['ok'] is True and bag['players'] == 1 and bag['total_chips'] == 30000 and bag['level_index'] == 5, bag
    assert c.val("SELECT string_agg(stage_no || '=' || state, ',' ORDER BY stage_no) FROM public.tournament_stages WHERE tournament_id = '%s'" % EV3) \
        == '1=bagged,2=registering,3=planned'
    ok('a_decided_flight_bags_early_once_nobody_can_come_back',
       'late registration open refused; one survivor bags 30,000 at level 5; per-flight purchases counted')

def run_staged_create(c):
    ok = F.ok
    source = (MIG / CREATE).read_text()
    sig = 'public.fn_create_staged_tournament_request(uuid,jsonb,uuid,uuid,jsonb)'
    md5 = "SELECT md5(prosrc) FROM pg_proc WHERE oid = '%s'::regprocedure" % sig
    # The chain this harness installs leaves production's exact body.
    assert c.val(md5) == 'bd4765c82e2a4449bfbabbba1d25cc7e', c.val(md5)
    c.psql(source.replace("'bd4765c82e2a4449bfbabbba1d25cc7e'", "'changed'"), error='STAGED_REQUEST_SOURCE_CHANGED')
    assert c.val(md5) == 'bd4765c82e2a4449bfbabbba1d25cc7e'
    c.psql(source)
    for proof in re.findall(r'^-- @live-proof: (.+?)\s*$', source, re.M):
        assert c.val('SELECT (%s)::text' % proof) == 'true', proof
    c.psql(source, error='STAGED_REQUEST_SOURCE_CHANGED')

    def create(key, plan, name):
        call = "public.fn_create_staged_tournament_request('%s','%s'::jsonb,'%s','%s','%s'::jsonb)" % (
            CLUB, json.dumps({'name': name}), key, V.OPERATOR, json.dumps(plan))
        return V.as_user(c, V.OPERATOR, call)

    plan = flight_plan(flights=3, days=1)
    made = create('a7000000-0000-4000-8000-0000000000f1', plan, 'Flight Series Main')
    assert made.get('request_state') == 'accepted' and made['stage_plan']['ok'] is True, made
    assert made['stage_plan']['flights'] == 3 and made['stage_plan']['days'] == 2
    event = made['tournament_id']
    assert c.val("SELECT capability_id || ':' || stage_count FROM public.tournament_stage_plans WHERE tournament_id = '%s'" % event) \
        == 'tournament.multi_day.multi_flight:4'
    assert c.val("SELECT is_multi_day || ':' || total_days FROM public.tournaments WHERE id = '%s'" % event) == 'true:2'
    again = create('a7000000-0000-4000-8000-0000000000f1', plan, 'Flight Series Main')
    assert again['stage_plan']['replay'] is True and again['tournament_id'] == event
    # A refused flight plan leaves nothing behind.
    count = c.val("SELECT count(*) FROM public.tournaments")
    refused = create('a7000000-0000-4000-8000-0000000000f2', flight_plan(ends=[12, 13]), 'Broken Flights')
    assert refused['request_state'] == 'not_created' and refused['reason'] == 'flight_end_levels_differ', refused
    assert c.val("SELECT count(*) FROM public.tournaments") == count
    # A single-flight plan still goes to the single-flight seal, unchanged.
    single = create('a7000000-0000-4000-8000-0000000000f3', V.PLAN, 'Two Day Request')
    available = c.val("SELECT public.fn_capability_available('tournament.multi_day.single_flight')") == 't'
    if available:
        assert single['request_state'] == 'accepted' and 'flights' not in single['stage_plan'], single
    else:
        assert single['reason'] == 'capability_unavailable' and single['request_state'] == 'not_created', single
    ok('staged_creation_seals_a_flight_plan_atomically', '3 flights + Day 2 created and sealed in one request; replay; refusal leaves nothing')




def run_blocked_over_flights(c):
    """20261217215729 installs over the multi-flight vocabulary production
    holds: every flight state and kind is kept and blocked / unblocked join
    them. A mixed vocabulary refuses and changes nothing."""
    ok = F.ok
    source = (MIG / V.BLOCKED).read_text()
    stage_check = ("SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid='public.tournament_stages'::regclass"
                   " AND conname='tournament_stages_state_check'")
    kind_check = ("SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid='public.tournament_stage_transitions'::regclass"
                  " AND conname='tournament_stage_transitions_kind_check'")
    before = (c.val(stage_check), c.val(kind_check))
    assert "'registering'" in before[0] and "'blocked'" not in before[0], before
    c.psql("""BEGIN;
ALTER TABLE public.tournament_stage_transitions DROP CONSTRAINT tournament_stage_transitions_kind_check,
  ADD CONSTRAINT tournament_stage_transitions_kind_check
  CHECK (kind IN ('seal','day_end','bag','reschedule','resume_begin','resume_complete'));
%s
COMMIT;""" % body(source), error='MULTI_DAY_STAGE_VOCABULARY_MIXED')
    assert (c.val(stage_check), c.val(kind_check)) == before
    c.psql(source)
    states, kinds = c.val(stage_check), c.val(kind_check)
    for v in ('planned', 'registering', 'running', 'day_ending', 'blocked', 'bagged', 'scheduled', 'resuming', 'closed', 'cancelled'):
        assert "'%s'" % v in states, (v, states)
    for v in ('seal', 'day_end', 'bag', 'reschedule', 'resume_begin', 'resume_complete', 'flight_start_begin',
              'flight_start_complete', 'flight_cancel', 'entries_closed', 'blocked', 'unblocked'):
        assert "'%s'" % v in kinds, (v, kinds)
    for proof in re.findall(r'^-- @live-proof: (.+?)\s*$', source, re.M):
        assert c.val('SELECT (%s)::text' % proof) == 'true', proof
    for proof in re.findall(r'^-- @live-proof: (.+?)\s*$', (MIG / VOCABULARY).read_text(), re.M):
        assert c.val('SELECT (%s)::text' % proof) == 'true', proof
    ok('blocked_stage_installs_over_the_flight_vocabulary', 'every flight state and kind kept')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--capability-migration', default=None)
    args = parser.parse_args()
    capability = Path(args.capability_migration) if args.capability_migration else next(iter(sorted(MIG.glob('20260924025555_*.sql'))), None)
    if capability is None or not capability.is_file():
        print('FAIL needs the capability registry migration 20260924025555', file=sys.stderr)
        return 2
    if os.geteuid() == 0:
        print('FAIL run as a non-root user (initdb refuses root)', file=sys.stderr)
        return 2
    with tempfile.TemporaryDirectory(prefix='multi-flight-') as directory:
        os.chmod(directory, 0o700)
        c = F.Cluster(directory)
        try:
            c.start()
            # Production's order: the multi-flight vocabulary (20261217164610)
            # installed before the durable blocked stage (20261217215729).
            V.run_all(c, capability, blocked=False)
            run_vocabulary(c)
            run_blocked_over_flights(c)
            run_seal(c)
            run_vocabulary_cases(c)
            run_seal_cases(c)
            run_custody(c)
            run_door(c)
            run_flight_scenario(c)
            run_gaps(c)
            run_staged_create(c)
        finally:
            c.stop()
    print('PASS multi-flight stages: %d cases on PostgreSQL %s' % (len(F.PASSED), F.PG))
    return 0


if __name__ == '__main__':
    sys.exit(main())
