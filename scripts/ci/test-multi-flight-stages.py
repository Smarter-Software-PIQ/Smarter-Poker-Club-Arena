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
        finally:
            c.stop()
    print('PASS multi-flight stages: %d cases on PostgreSQL %s' % (len(F.PASSED), F.PG))
    return 0


if __name__ == '__main__':
    sys.exit(main())
