#!/usr/bin/env python3
"""Multi-day stage view and operator doors (20260924063656).

Real PostgreSQL, private socket, disposable cluster. The fixture, the
production functions loaded from their newest migration, the capability
registry and the four multi-day foundation migrations are taken from
scripts/ci/test-multi-day-stage-foundation.py itself (imported, never
re-typed), so the two harnesses cannot drift apart. On top of that fixture
this harness installs 20260924063656, 20261216182322 and 20261216200206,
then proves, as a signed-in browser
caller (role authenticated, a JWT subject and a session id):

  - who may call: anon and service_role are refused by the grants; a caller
    with no subject, or with a revoked session, is refused before anything is
    read or written;
  - the capability gate: both doors refuse while the capability is below
    deployed without a sealed acceptance; withdrawal leaves accepted events
    resumable but never admits a new plan;
  - authority: the doors ask fn_can_create_games for the event's club and
    refuse everybody else; the view answers tournament_not_found for an event
    the caller could not read;
  - delegation and idempotent replay: every validation reason and every
    replay comes back from the service-role RPC unchanged;
  - own-bag-only visibility: after a real bag each player sees exactly their
    own stack and bounty head and no other player's id; the only thing about
    other players is the top-10 chip leaders by display name; a horse reads
    and is read exactly like a human;
  - the separate names-only qualification list is limited to a visible
    event's participants and operators, before and after consuming seats;
  - the Day 2 seat: once resumed, the view reports the caller's own live
    chair, and nobody else's.

The three production helpers the doors call and this harness cannot load from
a migration (fn_can_create_games, fn_caller_session_is_live and
fn_poker_can_read_games have no complete definition in supabase/migrations/ or
depend on the whole club schema) are stood in by minimal functions over tiny
tables, so each refusal is driven by exactly the input the real one reads.

Usage: PG_BIN=/usr/lib/postgresql/17/bin python3 scripts/ci/test-multi-day-stage-view.py
Must not run as root (initdb refuses). Prints one PASS line per case.
"""
import argparse
import importlib.util
import json
import os
import re
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('multi_day_foundation', HERE / 'test-multi-day-stage-foundation.py')
F = importlib.util.module_from_spec(spec)
spec.loader.exec_module(F)

MIG = F.MIG
CANDIDATE = '20260924063656_multi_day_stage_view_and_operator_doors.sql'
SAFETY = '20261216182322_multi_day_accepted_custody_and_stack_evidence.sql'
QUALIFIERS = '20261216200206_stage_qualifiers_are_visible_only_to_players_and_operators.sql'
BADGE = '20261217060744_a_sealed_stage_plan_is_the_only_door_to_the_multi_day_badge.sql'
BLOCKED = '20261217215729_a_refused_stage_bag_is_held_as_a_durable_blocked_stage_with_.sql'
NO_SERIES = '20261217152718_a_sealed_multi_day_event_never_becomes_a_restart_series.sql'
# The two launch-only money authorities, loaded from their newest definitions.
# md5(prosrc) read from production on 2026-12-17: the bodies proven here are
# the bodies that run there.
LAUNCH_ONLY = [
    ('20261002083400_a_table_start_reads_only_the_hands_after_its_settled_mark_an.sql',
     'fn_guard_tournament_start_readiness', '12257089f9e652db4bf9cf9ddb83565b'),
    ('20261114161610_a_guarantee_moves_no_chips_until_every_entry_window_closes.sql',
     'fn_ca_fund_overlay_on_lock', '82a4cbb3ab21eb829954fed645632be6'),
    ('20260828021141_guard_completed_ranks_survivors.sql',
     'trg_tournaments_rank_before_complete', '8fcb5c68f8b848463095a792a05b5ea3'),
]
ELIMINATED = 'e1000000-0000-4000-8000-000000000099'
LEGACY = 'a1000000-0000-4000-8000-0000000000aa'
T1, T2, T4, CLUB = F.T1, F.T2, F.T4, F.CLUB
USERS, HORSE, STACKS = F.USERS, F.HORSE, F.STACKS
OPERATOR = 'f7000000-0000-4000-8000-000000000001'
OUTSIDER = 'f7000000-0000-4000-8000-000000000002'   # signed in, not a club reader
RAILBIRD = 'f7000000-0000-4000-8000-000000000003'   # club reader, never entered
SESSION = 'a7000000-0000-4000-8000-000000000001'
DEAD_SESSION = 'a7000000-0000-4000-8000-0000000000ff'
MISSING = 'a1000000-0000-4000-8000-0000000000ee'
PLAN = {'time_zone': 'America/Chicago',
        'stages': [{'stage_no': 1, 'end_after_level': 12},
                   {'stage_no': 2, 'scheduled_start_utc': '2099-01-01T17:00:00Z'}]}

STANDINS = r"""
-- The three production helpers the doors and the view consult, reduced to the
-- one input each really reads.
CREATE TABLE auth.sessions (id uuid PRIMARY KEY);
CREATE TABLE public.harness_game_creators (club_id uuid, user_id uuid, PRIMARY KEY (club_id, user_id));
CREATE TABLE public.harness_game_readers (club_id uuid, user_id uuid, PRIMARY KEY (club_id, user_id));
CREATE FUNCTION public.fn_caller_session_is_live() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, auth AS $$
  SELECT COALESCE(auth.role() = 'service_role', false) OR EXISTS (
    SELECT 1 FROM auth.sessions s
     WHERE s.id = (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'session_id')::uuid) $$;
CREATE FUNCTION public.fn_can_create_games(p_club_id uuid, p_user_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.harness_game_creators g WHERE g.club_id = p_club_id AND g.user_id = p_user_id) $$;
CREATE FUNCTION public.fn_poker_can_read_games(p_club_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.harness_game_readers g WHERE g.club_id = p_club_id AND g.user_id = auth.uid()) $$;
-- The seat label the view prints.
ALTER TABLE public.tables ADD COLUMN name text;
"""


def claims(uid, session=SESSION):
    body = {'role': 'authenticated'}
    if uid is not None:
        body['sub'] = uid
    if session is not None:
        body['session_id'] = session
    return json.dumps(body)


def as_user(c, uid, call, session=SESSION, error=None):
    sql = ("SET ROLE authenticated; SET request.jwt.claims = '%s'; SELECT (%s)::text;"
           % (claims(uid, session), call))
    if error is not None:
        return c.psql(sql, error=error)
    return json.loads(c.psql(sql).splitlines()[-1])


def view(c, uid, tournament=T1, session=SESSION):
    return as_user(c, uid, "public.fn_tournament_stage_view('%s')" % tournament, session)


def qualifiers(c, uid, stage=1, offset=0, tournament=T1, session=SESSION):
    return as_user(c, uid, "public.fn_tournament_stage_qualifiers('%s',%d,%d)" % (
        tournament, stage, offset), session)


def seal(c, uid, tournament, plan, session=SESSION, error=None):
    return as_user(c, uid, "public.fn_operator_seal_stage_plan('%s', '%s'::jsonb)" % (tournament, json.dumps(plan)),
                   session, error)


def reschedule(c, uid, start_sql, generation, reason='venue change', stage=2, session=SESSION, error=None):
    return as_user(c, uid, "public.fn_operator_reschedule_stage('%s', %d, %s, %d, '%s')"
                   % (T1, stage, start_sql, generation, reason), session, error)


def count(c, table):
    return c.val('SELECT count(*) FROM public.%s' % table)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--capability-migration', default=None,
                        help='path to 20260924025555_*.sql when it is not yet in supabase/migrations/')
    args = parser.parse_args()
    capability = Path(args.capability_migration) if args.capability_migration else next(iter(sorted(MIG.glob('20260924025555_*.sql'))), None)
    if capability is None or not capability.is_file():
        print('FAIL the multi-day stage view depends on the capability registry migration 20260924025555; '
              'pass --capability-migration PATH when it is not in supabase/migrations/.', file=sys.stderr)
        return 2
    if os.geteuid() == 0:
        print('FAIL run as a non-root user (initdb refuses root)', file=sys.stderr)
        return 2
    with tempfile.TemporaryDirectory(prefix='multi-day-view-') as directory:
        os.chmod(directory, 0o700)
        c = F.Cluster(directory)
        try:
            c.start()
            run_all(c, capability)
        finally:
            c.stop()
    print('PASS multi-day stage view and operator doors: %d cases on PostgreSQL %s' % (len(F.PASSED), F.PG))
    return 0


def run_all(c, capability, blocked=True):
    """blocked=False leaves 20261217215729 to a caller that installs it in
    production's order (after the multi-flight vocabulary, 20261217164610)."""
    ok = F.ok
    c.psql(F.FIXTURE)
    c.psql((MIG / '20260429i_x17_widen_tournaments_status_completing.sql').read_text())
    for file_name, name in F.SOURCES:
        c.psql(F.function_source(file_name, name))
    c.psql(F.TRIGGERS)
    c.psql(capability.read_text())
    # This tournament predates readiness and must never acquire a new plan.
    c.psql("INSERT INTO public.tournaments (id, name, status, club_id, tournament_type, variant)"
           " VALUES ('%s', 'Legacy', 'REGISTERING', '%s', 'MTT', 'nlh')" % (LEGACY, CLUB))
    c.psql((MIG / '20260902052302_a_half_guarded_feature_is_a_feature_that_can_be_half_built.sql').read_text())
    # The production money-RPC DDL guard the foundation harness carries.
    c.psql(F.MONEY_REGISTRY_GUARD)
    for name in F.CANDIDATES:
        source = (MIG / name).read_text()
        if name.startswith('20260924043239'):
            # Apply the three stage-specific refusal code changes from
            # 20261012061427. The safety migration pins the resulting full bodies.
            correction = next(MIG.glob('20261012061427_*')).read_text()
            rows = re.findall(r"\('public.fn_(?:bag_tournament_stage|seat_stage_entitlement|complete_stage_resume)\([^']+\)',\$q\$(.+?)\$q\$,'55000',1\)", correction)
            assert len(rows) == 3, rows
            for row in rows:
                old = row.replace('<<C>>', "'40001'")
                assert source.count(old) == 1, old
                source = source.replace(old, row.replace('<<C>>', "'55000'"))
        c.psql(source)

    # ---- the migration refuses without its prerequisites ------------------
    c.psql((MIG / CANDIDATE).read_text(), error='MULTI_DAY_VIEW_PREREQUISITES_MISSING')
    c.psql(STANDINS)
    c.psql((MIG / CANDIDATE).read_text())
    c.psql((MIG / CANDIDATE).read_text(), error='MULTI_DAY_VIEW_NAME_TAKEN')
    proofs = re.findall(r'^-- @live-proof: (.+?)\s*$', (MIG / CANDIDATE).read_text(), re.M)
    assert proofs
    for proof in proofs:
        assert c.val('SELECT (%s)::text' % proof) == 'true', proof
    ok('installs_after_the_foundation_and_its_live_proof_holds', '%d proof(s); prerequisites and name refused' % len(proofs))

    # Execute both exact receipt adapters. Only their historical install
    # prechecks refer to the complete out-of-scope creator and its commerce
    # implementation. Stand in for that one dependency with a real INSERT,
    # retaining acceptance triggers, role checks, immutable receipts and seal.
    c.psql("""
        CREATE SCHEMA smarter_private;
        CREATE FUNCTION public.fn_create_tournament(p_club_id uuid, p_config jsonb)
        RETURNS jsonb LANGUAGE plpgsql AS $body$
        DECLARE event uuid;
        BEGIN
          INSERT INTO public.tournaments (name, club_id, status, tournament_type, variant)
            VALUES (p_config->>'name', p_club_id, 'REGISTERING', 'MTT', 'nlh') RETURNING id INTO event;
          RETURN jsonb_build_object('success', true, 'tournament_id', event);
        END $body$;
    """)
    for version in ('20261101031811', '20261101034459'):
        source = next(MIG.glob(version + '_*')).read_text()
        c.psql('BEGIN; ' + source.split('END $pre$;', 1)[1])

    safety = (MIG / SAFETY).read_text()
    # A late mismatch in a live body must roll back every preceding edit.
    baseline = c.val("SELECT md5(prosrc) FROM pg_proc WHERE oid='public.fn_bag_tournament_stage(uuid,uuid,integer,jsonb)'::regprocedure")
    c.psql(safety.replace('30d6df6f3ed0d8ccdc8f888e358ab360', 'changed'), error='STAGE_SOURCE_CHANGED')
    assert c.val("SELECT to_regprocedure('public.fn_can_continue_multi_day(uuid)') IS NULL") == 't'
    assert c.val("SELECT md5(prosrc) FROM pg_proc WHERE oid='public.fn_bag_tournament_stage(uuid,uuid,integer,jsonb)'::regprocedure") == baseline
    c.psql(safety)
    proofs = re.findall(r'^-- @live-proof: (.+?)\s*$', safety, re.M)
    assert proofs
    for proof in proofs:
        assert c.val('SELECT (%s)::text' % proof) == 'true', proof
    for role in ('anon', 'authenticated'):
        c.psql("SET ROLE %s; SELECT public.fn_can_continue_multi_day('%s');" % (role, LEGACY), error='permission denied')
    ok('continuation_is_private_and_all_installed_proofs_hold', '%d proof(s)' % len(proofs))

    source = (MIG / QUALIFIERS).read_text()
    c.psql(source)
    proofs = re.findall(r'^-- @live-proof: (.+?)\s*$', source, re.M)
    assert proofs
    for proof in proofs:
        assert c.val('SELECT (%s)::text' % proof) == 'true', proof
    for role in ('anon', 'service_role'):
        c.psql("SET ROLE %s; SELECT public.fn_tournament_stage_qualifiers('%s',1);" % (role, T1),
               error='permission denied')

    install_badge_door(c)

    c.psql("INSERT INTO auth.sessions VALUES ('%s');" % SESSION)
    c.psql("INSERT INTO public.harness_game_creators VALUES ('%s','%s');" % (CLUB, OPERATOR))
    for uid in USERS + [OPERATOR, RAILBIRD]:
        c.psql("INSERT INTO public.harness_game_readers VALUES ('%s','%s');" % (CLUB, uid))

    # ---- grants --------------------------------------------------------------
    for role in ('anon', 'service_role'):
        c.psql("SET ROLE %s; SELECT public.fn_tournament_stage_view('%s');" % (role, T1), error='permission denied')
        c.psql("SET ROLE %s; SELECT public.fn_operator_seal_stage_plan('%s', '{}'::jsonb);" % (role, T1), error='permission denied')
        c.psql("SET ROLE %s; SELECT public.fn_operator_reschedule_stage('%s', 2, now(), 1, 'x');" % (role, T1), error='permission denied')
    # The service-role RPCs themselves stay closed to a browser.
    as_user(c, OPERATOR, "public.fn_seal_tournament_stage_plan('%s', '{}'::jsonb)" % T1, error='permission denied')
    as_user(c, OPERATOR, "public.fn_reschedule_tournament_stage('%s', 2, now(), 1, 'x')" % T1, error='permission denied')
    ok('only_authenticated_may_call_and_the_service_rpcs_stay_closed', 'anon and service_role refused')

    # ---- no subject, dead session --------------------------------------------
    assert qualifiers(c, None)['reason'] == 'not_authenticated'
    assert qualifiers(c, USERS[0], session=DEAD_SESSION)['reason'] == 'not_authenticated'
    assert qualifiers(c, OPERATOR, stage=0)['reason'] == 'invalid_request'
    assert qualifiers(c, OPERATOR, stage=14)['reason'] == 'invalid_request'
    assert qualifiers(c, OPERATOR, offset=-1)['reason'] == 'invalid_request'
    assert view(c, None) == {'ok': False, 'reason': 'not_authenticated'}
    assert view(c, USERS[0], session=DEAD_SESSION) == {'ok': False, 'reason': 'session_revoked'}
    seal(c, None, T1, PLAN, error='Authentication required')
    seal(c, OPERATOR, T1, PLAN, session=DEAD_SESSION, error='SESSION_REVOKED')
    reschedule(c, OPERATOR, "now() + interval '1 day'", 1, session=DEAD_SESSION, error='SESSION_REVOKED')
    assert count(c, 'tournament_stage_plans') == '0'
    ok('no_subject_or_a_revoked_session_is_refused_first', 'nothing read, nothing written')

    # ---- capability below deployed -------------------------------------------
    assert seal(c, OPERATOR, LEGACY, PLAN) == {'ok': False, 'reason': 'capability_unavailable'}
    assert reschedule(c, OPERATOR, "now() + interval '1 day'", 1) == {'ok': False, 'reason': 'capability_unavailable'}
    assert count(c, 'tournament_stage_plans') == '0'
    got = view(c, USERS[0], tournament=LEGACY)
    assert got == {'ok': True, 'tournament_id': LEGACY, 'status': 'REGISTERING', 'plan': None}, got
    ok('doors_refuse_below_deployed_and_the_read_reports_no_plan', 'capability planned')

    F.set_capability(c, 'deployed', 1)
    assert seal(c, OPERATOR, LEGACY, PLAN)['reason'] == 'acceptance_version_missing'
    F.seed_event(c)
    assert c.rpc("public.fn_can_continue_multi_day('%s')" % T1) is False

    # ---- authority -------------------------------------------------------------
    for uid in (USERS[0], RAILBIRD, OUTSIDER):
        assert seal(c, uid, T1, PLAN) == {'ok': False, 'reason': 'not_authorised'}, uid
        assert reschedule(c, uid, "now() + interval '1 day'", 1) == {'ok': False, 'reason': 'not_authorised'}, uid
    assert seal(c, OPERATOR, MISSING, PLAN) == {'ok': False, 'reason': 'tournament_not_found'}
    assert count(c, 'tournament_stage_plans') == '0'
    assert view(c, OUTSIDER) == {'ok': False, 'reason': 'tournament_not_found'}
    assert view(c, USERS[0], tournament=MISSING) == {'ok': False, 'reason': 'tournament_not_found'}
    ok('doors_ask_the_club_authority_and_the_read_hides_unreadable_events', 'player, railbird and outsider refused')

    # ---- delegation and idempotent replay -------------------------------------
    bad = seal(c, OPERATOR, T4, dict(PLAN, time_zone='Mars/Olympus'))
    assert bad == {'ok': False, 'reason': 'time_zone_unknown'}, bad
    early = seal(c, OPERATOR, T4, {'time_zone': 'UTC', 'stages': [{'stage_no': 1, 'end_after_level': 4}, PLAN['stages'][1]]})
    assert early['reason'] == 'entry_window_crosses_day_end', early
    sealed = seal(c, OPERATOR, T1, PLAN)
    assert sealed['ok'] and sealed['replay'] is False and sealed['stage_count'] == 2, sealed
    again = seal(c, OPERATOR, T1, PLAN)
    assert again['ok'] and again['replay'] is True and again['plan_hash'] == sealed['plan_hash'], again
    other = seal(c, OPERATOR, T1, dict(PLAN, time_zone='UTC'))
    assert other['reason'] == 'plan_already_sealed', other
    assert count(c, 'tournament_stage_plans') == '1'
    assert c.val("SELECT count(*) FROM public.tournament_stage_transitions WHERE kind='seal'") == '1'
    # R6 (20261217060744): the seal writes the badge with the plan. This line
    # pinned "never writes the badge" until the guard admitted a sealed plan.
    assert c.val("SELECT count(*) FROM public.tournaments WHERE id='%s' AND is_multi_day AND total_days=2" % T1) == '1'
    assert c.val("SELECT count(*) FROM public.tournaments WHERE is_multi_day OR total_days > 1") == '1'
    ok('seal_door_delegates_validation_and_replays_one_receipt', 'two invalid plans refused by the RPC; one seal')
    badge_door_cases(c)
    sealed_event_never_repeats(c)

    # ---- the read before the launch ---------------------------------------------
    before = view(c, USERS[0])
    assert before['ok'] and before['status'] == 'REGISTERING', before
    assert before['plan'] == {'rule_version': 'multi-day-v1', 'time_zone': 'America/Chicago', 'stage_count': 2}, before
    assert [s['state'] for s in before['stages']] == ['planned', 'planned'], before
    assert before['stages'][0]['end_after_level'] == 12 and before['stages'][1]['end_after_level'] is None
    assert before['current_stage'] == {'stage_no': 1, 'day_no': 1, 'state': 'planned'}, before
    assert before['next_start']['stage_no'] == 2 and before['next_start']['time_zone'] == 'America/Chicago', before
    assert before['next_start']['scheduled_start_utc'].startswith('2099-01-01T17:00:00'), before
    assert before['my_bag'] is None and before['my_seat'] is None and before['chip_leaders'] == [] and before['bag'] is None
    ok('read_before_the_launch_is_the_schedule_and_its_zone')

    # ---- a real Day 1 and a real bag (service role, as the engine) ----------------
    F.set_capability(c, 'tested', 2)
    assert c.rpc("public.fn_can_continue_multi_day('%s')" % T1) is True
    assert c.rpc("public.fn_can_continue_multi_day('%s')" % T4) is False
    assert seal(c, OPERATOR, T4, PLAN)['reason'] == 'capability_unavailable'
    assert c.rpc("public.fn_seal_tournament_stage_plan('%s', '%s'::jsonb)" % (T4, json.dumps(PLAN)))['reason'] == 'capability_unavailable'
    assert count(c, 'tournament_stage_plans') == '1'
    assert c.val("BEGIN; UPDATE public.tournaments SET club_id=gen_random_uuid() WHERE id='%s';"
                 " SELECT public.fn_can_continue_multi_day('%s'); ROLLBACK;" % (T1, T1)) == 'f'
    for fault in ("capability_versions='{}'", "concluded_at=now(), conclusion='completed'", "union_id=gen_random_uuid()"):
        assert c.val("BEGIN; UPDATE public.accepted_event_operations SET %s WHERE event_id='%s';"
                     " SELECT public.fn_can_continue_multi_day('%s'); ROLLBACK;" % (fault, T1, T1)) == 'f'
    ok('withdrawal_continues_only_the_exact_accepted_and_sealed_event')
    F.launch_and_play(c)
    F.heartbeat(c)
    assert c.rpc("public.fn_begin_stage_end('%s', '%s', 1, 12)" % (T1, F.LEASE))['ok']
    bag_call = "public.fn_bag_tournament_stage('%s', '%s', 1, '%s'::jsonb)" % (T1, F.LEASE, F.watermarks(c))
    assert c.rpc(bag_call.replace(F.LEASE, F.LEASE2))['reason'] == 'lease_lost'
    frozen = c.val("BEGIN; INSERT INTO public.engine_maintenance_break (enforce_freeze, phase, announced_at, break_started_at, break_ends_at)"
                   " VALUES (true, 'counting_down', now() - interval '3 minutes', now() - interval '1 minute', now() + interval '4 minutes');"
                   " SET LOCAL ROLE service_role; SELECT %s; ROLLBACK;" % bag_call)
    assert json.loads(frozen)['reason'] == 'platform_frozen', frozen
    for delta in (0, 1):
        # Even a matching roster mirror is not accepted-hand evidence.
        denied = json.loads(c.val(
            "BEGIN; UPDATE public.hand_atomic_commits SET stack_result=stack_result #- '{written,%s}';"
            " UPDATE public.table_seats SET stack=stack+%d WHERE user_id='%s';"
            " SET LOCAL ROLE service_role; SELECT %s; ROLLBACK;" % (USERS[0], delta, USERS[0], bag_call)))
        assert denied['ok'] is False and denied['reason'] == 'felt_differs_from_accepted_hand', denied
        assert denied['seats'] == [{'user_id': USERS[0], 'felt': STACKS[0] + delta,
                                    'accepted': None, 'hand_number': None}], denied
    assert count(c, 'tournament_stage_bags') == '0'
    ok('missing_hand_evidence_refuses_bag_even_for_a_matching_stack')
    if blocked:
        a_refused_bag_is_a_durable_blocked_stage(c, bag_call)
    assert qualifiers(c, OPERATOR)['reason'] == 'qualification_unavailable'
    bag = c.rpc(bag_call)
    assert bag['total_chips'] == sum(STACKS)
    assert c.rpc(bag_call)['replay'] is True
    assert bag['ok'] and bag['players'] == 6, bag

    # No railbird, removed member, other tournament, or fabricated bag can
    # supply authority. Source each name from its exact roster registration.
    missing = {'ok': False, 'reason': 'tournament_not_found'}
    assert qualifiers(c, OUTSIDER) == qualifiers(c, RAILBIRD) == missing
    assert qualifiers(c, USERS[0], tournament=MISSING) == missing
    assert qualifiers(c, USERS[0], tournament=T2) == missing
    assert qualifiers(c, ELIMINATED) == missing
    c.psql("INSERT INTO public.harness_game_readers VALUES ('%s','%s');" % (CLUB, ELIMINATED))
    operator_list = qualifiers(c, OPERATOR)
    assert operator_list == {'ok': True, 'tournament_id': T1, 'stage_no': 1,
                             'target_stage_no': 2, 'total': 6, 'offset': 0,
                             'qualifiers': [{'display_name': 'player%d' % i, 'is_self': False}
                                            for i in range(6)]}, operator_list
    assert qualifiers(c, ELIMINATED) == operator_list
    assert qualifiers(c, OPERATOR, stage=2)['reason'] == 'qualification_unavailable'
    for i, uid in enumerate(USERS):
        expected = [{'display_name': 'player%d' % n, 'is_self': n == i} for n in range(6)]
        assert qualifiers(c, uid) == {**operator_list, 'qualifiers': expected}
        for offset in (3, 6):
            assert qualifiers(c, uid, offset=offset) == {
                **operator_list, 'offset': offset, 'qualifiers': expected[offset:]}
    ok('qualifier_names_require_event_access_and_durable_rights', 'no identifiers, chips, ranks, roles or seats')

    order = sorted(range(6), key=lambda i: (-STACKS[i], 'player%d' % i))
    expected_leaders = [{'rank': n + 1, 'display_name': 'player%d' % i, 'stack': STACKS[i]} for n, i in enumerate(order)]
    for i, uid in enumerate(USERS):
        got = view(c, uid)
        assert got['status'] == 'BAGGED', got
        assert got['current_stage'] == {'stage_no': 1, 'day_no': 1, 'state': 'bagged'}, got
        assert got['next_start']['state'] == 'scheduled' and got['next_start']['schedule_generation'] == 1, got
        assert got['my_bag'] == {'stage_no': 1, 'day_no': 1, 'stack': STACKS[i], 'bounty_head': 100 + i}, (uid, got)
        assert got['my_seat'] is None, got
        assert got['bag'] == {'stage_no': 1, 'day_no': 1, 'players': 6}, got
        assert got['chip_leaders'] == expected_leaders, got
        text = json.dumps(got)
        for j, other in enumerate(USERS):
            assert other not in text, (uid, other)
        for key in ('user_id', 'is_horse', 'horse_id', 'club_id', 'registration_id'):
            assert key not in text, (uid, key)
    railbird = view(c, RAILBIRD)
    assert railbird['my_bag'] is None and railbird['chip_leaders'] == expected_leaders, railbird
    horse = view(c, HORSE)
    human = view(c, USERS[3])
    assert set(horse) == set(human) and set(horse['my_bag']) == set(human['my_bag'])
    assert {'rank': order.index(5) + 1, 'display_name': 'player5', 'stack': STACKS[5]} in horse['chip_leaders']
    ok('each_player_sees_only_their_own_bag_and_the_top_ten_by_name',
       '6 players, no other id in any answer, horse read like a human')

    # ---- ten leaders, never more ---------------------------------------------------
    # Six more bags (smaller stacks, no roster name) inside a transaction that
    # rolls back: twelve bagged, ten listed, the two shortest left out.
    out = c.psql(
        "BEGIN; SELECT set_config('app.multi_day_stage_writer', '%s', true);"
        " INSERT INTO public.tournament_stage_bags (tournament_id, stage_no, bag_id, registration_id, user_id, stack,"
        "   bounty_head, source_table_id, source_seat_id, source_seat_number)"
        " SELECT '%s', 1, '%s', gen_random_uuid(), gen_random_uuid(), n, 0, '%s', gen_random_uuid(), 9"
        "   FROM generate_series(1, 6) n;"
        " SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claims = '%s';"
        " SELECT (public.fn_tournament_stage_qualifiers('%s',1))::text;"
        " SELECT (public.fn_tournament_stage_view('%s'))::text; ROLLBACK;"
        % (T1, T1, bag['bag_id'], F.TABLES[0], claims(USERS[0]), T1, T1))
    durable, padded = [json.loads(line) for line in out.splitlines() if line.startswith('{')][-2:]
    assert durable == qualifiers(c, USERS[0]), durable
    assert padded['bag']['players'] == 12, padded
    assert len(padded['chip_leaders']) == 10, padded
    assert [l['stack'] for l in padded['chip_leaders'][-4:]] == [6, 5, 4, 3], padded
    assert padded['chip_leaders'][-1]['display_name'] == 'Player', padded
    assert c.val("SELECT count(*) FROM public.tournament_stage_bags") == '6'
    ok('the_leader_list_is_capped_at_ten', '12 bagged, 10 listed, a missing roster name reads Player')

    # ---- reschedule door --------------------------------------------------------------
    stale = reschedule(c, OPERATOR, "'2098-06-01T17:00:00Z'", 7)
    assert stale['reason'] == 'schedule_generation_stale' and stale['schedule_generation'] == 1, stale
    past = reschedule(c, OPERATOR, "now() - interval '1 minute'", 1)
    assert past['reason'] == 'start_not_in_future', past
    moved = reschedule(c, OPERATOR, "'2098-06-01T17:00:00Z'", 1)
    assert moved['ok'] and moved['replay'] is False and moved['schedule_generation'] == 2, moved
    replay = reschedule(c, OPERATOR, "'2098-06-01T17:00:00Z'", 1)
    assert replay['ok'] and replay['replay'] is True, replay
    assert c.val("SELECT count(*) FROM public.tournament_stage_transitions WHERE kind='reschedule'") == '1'
    after = view(c, USERS[0])
    assert after['next_start']['schedule_generation'] == 2
    assert after['stages'][1]['original_start_utc'] is None
    operator_stages = view(c, OPERATOR)['stages']
    assert operator_stages[0]['original_start_utc'] is None
    assert operator_stages[1]['original_start_utc'] == PLAN['stages'][1]['scheduled_start_utc']
    assert operator_stages[1]['scheduled_start_utc'] == after['next_start']['scheduled_start_utc'], after
    assert after['next_start']['scheduled_start_utc'].startswith('2098-06-01T17:00:00'), after
    for uid in (USERS[0], RAILBIRD, OUTSIDER):
        assert reschedule(c, uid, "'2098-07-01T17:00:00Z'", 2) == {'ok': False, 'reason': 'capability_unavailable'}
    assert as_user(c, OPERATOR, "public.fn_operator_reschedule_stage('%s', 2, now(), 2, 'x')" % T4)['reason'] == 'capability_unavailable'
    assert view(c, USERS[0])['my_bag']['stack'] == STACKS[0]   # a withdrawn capability strands nobody
    ok('reschedule_door_delegates_replays_and_excludes_nonoperators_after_withdrawal', 'generation 1 -> 2, one receipt')

    # ---- resume, then the Day 2 seat -----------------------------------------------------
    moved = reschedule(c, OPERATOR, 'clock_timestamp() + interval \'2 seconds\'', 2, reason='start now')
    assert moved['ok'] and moved['schedule_generation'] == 3, moved
    time.sleep(2.5)
    for n, tid in enumerate(F.DAY2_TABLES):
        c.psql("INSERT INTO public.tables (id, tournament_id, club_id, status, name) VALUES ('%s','%s','%s','waiting','Table %d');"
               % (tid, T1, CLUB, n + 4))
    F.heartbeat(c)
    level = json.dumps({'index': 13, 'small_blind': 400, 'big_blind': 800, 'ante': 800, 'duration_ms': 1200000})
    begun = c.rpc("public.fn_begin_stage_resume('%s', 2, gen_random_uuid(), 3, '%s', '%s'::jsonb)" % (T1, F.LEASE, level))
    assert begun['ok'], begun
    rid = begun['resume_id']
    during = view(c, USERS[0])
    assert during['next_start']['state'] == 'resuming' and during['my_seat'] is None, during
    ents = c.psql("SELECT e.id || '|' || e.user_id FROM public.tournament_qualification_entitlements e"
                  " WHERE e.tournament_id='%s' ORDER BY e.user_id;" % T1).splitlines()
    seats = {}
    for n, row in enumerate(ents):
        ent, uid = row.split('|')
        table, seat = F.DAY2_TABLES[n % 2], n // 2 + 1
        seats[uid] = (table, 'Table %d' % (n % 2 + 4), seat)
        assert c.rpc("public.fn_seat_stage_entitlement('%s', '%s', '%s', '%s', '%s', %d)"
                     % (T1, rid, F.LEASE, ent, table, seat))['ok']
    assert c.rpc("public.fn_complete_stage_resume('%s', '%s', '%s')" % (T1, rid, F.LEASE))['ok']
    for uid in USERS:
        got = view(c, uid)
        table, name, seat = seats[uid]
        assert got['status'] == 'RUNNING' and got['current_stage'] == {'stage_no': 2, 'day_no': 2, 'state': 'running'}, got
        assert got['my_seat'] == {'stage_no': 2, 'day_no': 2, 'table_id': table, 'table_name': name, 'seat_number': seat}, got
        assert got['next_start'] is None, got
        for other in USERS:
            if other != uid:
                assert other not in json.dumps(got)
    assert qualifiers(c, OPERATOR) == operator_list
    assert qualifiers(c, HORSE)['qualifiers'][5] == {'display_name': 'player5', 'is_self': True}
    assert qualifiers(c, RAILBIRD) == missing
    ok('qualified_names_survive_withdrawal_and_consumed_seats')
    assert view(c, RAILBIRD)['my_seat'] is None
    assert c.val("SELECT sum(stack) = %d FROM public.table_seats WHERE left_at IS NULL" % sum(STACKS)) == 't'
    assert c.val("SELECT public.fn_capability_available('tournament.multi_day.single_flight')") == 'f'
    F.set_capability(c, 'deployed', 3)
    assert seal(c, OPERATOR, T2, PLAN)['reason'] == 'tournament_not_plannable'
    ok('after_the_resume_each_player_reads_only_their_own_day_two_chair', '6 chairs, horse included')

    verify_creation_replay(c)
    verify_two_day_run_against_one_session_control(c)

GUARD_MD5 = "SELECT md5(prosrc) FROM pg_proc WHERE oid='public.fn_tournaments_refuse_unbuilt_multi_day()'::regprocedure"
SEAL_MD5 = "SELECT md5(prosrc) FROM pg_proc WHERE oid='public.fn_seal_tournament_stage_plan(uuid,jsonb)'::regprocedure"
GUARD_TRIGGER = ("SELECT oid::text || ':' || md5(pg_get_triggerdef(oid)) FROM pg_trigger"
                 " WHERE tgrelid='public.tournaments'::regclass AND tgname='trg_tournaments_refuse_unbuilt_multi_day'")
BADGE_REFUSED = 'written only by a sealed stage plan'
STRUCTURE_REFUSED = 'Multi flight tournament structure is not built'
BADGE_PERMANENT = 'badge of a sealed event is permanent'
STRUCTURE = [('day_number', '2'), ('parent_tournament_id', "'%s'" % T2), ('survivors_advance_to', "'%s'" % T2),
             ('flight_number', '2'), ('flight_end_chips_snapshot', "'{}'::jsonb")]


def install_badge_door(c):
    """R6 (20261217060744). Installs over production's exact two bodies, refuses
    any drift without changing anything, and leaves the trigger untouched."""
    source = (MIG / BADGE).read_text()
    before = (c.val(GUARD_MD5), c.val(SEAL_MD5))
    # md5(prosrc) of both functions as read from production on 2026-12-17.
    assert before == ('428b31045fc54a32e6207a6c15200cf5', 'af99631497291f3264a7c9d02d1bc24b'), before
    trigger = c.val(GUARD_TRIGGER)
    c.psql(source.replace('428b31045fc54a32e6207a6c15200cf5', 'changed'), error='MULTI_DAY_GUARD_SOURCE_CHANGED')
    # The seal pin fails after the guard was replaced: the transaction undoes both.
    c.psql(source.replace('af99631497291f3264a7c9d02d1bc24b', 'changed'), error='STAGE_SEAL_SOURCE_CHANGED')
    c.psql("BEGIN; SET LOCAL session_replication_role = replica;"
           " UPDATE public.tournaments SET total_days = 2 WHERE id = '%s'; COMMIT;" % LEGACY)
    c.psql(source, error='MULTI_DAY_BADGE_ALREADY_PRESENT')
    c.psql("BEGIN; SET LOCAL session_replication_role = replica;"
           " UPDATE public.tournaments SET total_days = 1 WHERE id = '%s'; COMMIT;" % LEGACY)
    assert (c.val(GUARD_MD5), c.val(SEAL_MD5)) == before
    c.psql(source)
    assert c.val(GUARD_MD5) != before[0] and c.val(SEAL_MD5) != before[1]
    assert c.val(GUARD_TRIGGER) == trigger, 'the seven-column trigger was dropped or re-created'
    proofs = re.findall(r'^-- @live-proof: (.+?)\s*$', source, re.M)
    assert len(proofs) == 4, proofs
    for proof in proofs:
        assert c.val('SELECT (%s)::text' % proof) == 'true', proof
    # The preimage pins make a second install a refusal, never a second patch.
    c.psql(source, error='MULTI_DAY_GUARD_SOURCE_CHANGED')
    # Every earlier live proof of the chain still holds on the patched seal.
    for name in (SAFETY, CANDIDATE):
        for proof in re.findall(r'^-- @live-proof: (.+?)\s*$', (MIG / name).read_text(), re.M):
            assert c.val('SELECT (%s)::text' % proof) == 'true', proof
    F.ok('badge_door_installs_over_the_exact_production_bodies_only',
         'guard or seal drift and an existing badge refused; trigger untouched; %d proofs' % len(proofs))


def badge_door_cases(c):
    """Called with T1 sealed (and so badged), T4 unsealed, the capability deployed."""
    marker = "SELECT set_config('app.multi_day_stage_seal', '%s', true);"
    # ---- no sealed plan: refused, marker or not, UPDATE or INSERT ------------
    for column, value in [('is_multi_day', 'true'), ('total_days', '3')]:
        c.psql("UPDATE public.tournaments SET %s = %s WHERE id = '%s';" % (column, value, T4), error=BADGE_REFUSED)
        c.psql("BEGIN; %s UPDATE public.tournaments SET %s = %s WHERE id = '%s'; COMMIT;"
               % (marker % T4, column, value, T4), error=BADGE_REFUSED)
    c.psql("BEGIN; %s UPDATE public.tournaments SET is_multi_day = true, total_days = 2 WHERE id = '%s'; COMMIT;"
           % (marker % T4, T4), error=BADGE_REFUSED)
    c.psql("INSERT INTO public.tournaments (name, status, is_multi_day, total_days) VALUES ('born badged', 'REGISTERING', true, 2);",
           error=BADGE_REFUSED)
    c.psql("INSERT INTO public.tournaments (name, status, total_days) VALUES ('born long', 'REGISTERING', 2);", error=BADGE_REFUSED)
    # A restart clone copies both badge columns of its source and arrives as an INSERT.
    c.psql("BEGIN; %s INSERT INTO public.tournaments (name, status, club_id, tournament_type, variant, is_multi_day, total_days)"
           " SELECT name, 'REGISTERING', club_id, tournament_type, variant, is_multi_day, total_days"
           " FROM public.tournaments WHERE id = '%s'; COMMIT;" % (marker % T1, T1), error=BADGE_REFUSED)

    # ---- a sealed plan, badge taken off for the test only (rolled back) -------
    def unbadged(statements, error=None):
        script = ("BEGIN; SET LOCAL session_replication_role = replica;"
                  " UPDATE public.tournaments SET is_multi_day = false, total_days = 1 WHERE id = '%s';"
                  " %s SET LOCAL session_replication_role = origin; %s ROLLBACK;" % (T1, statements[0], statements[1]))
        return c.psql(script, error=error) if error else c.psql(script)
    write = "UPDATE public.tournaments SET is_multi_day = true, total_days = %d WHERE id = '" + T1 + "';"
    unbadged(('', write % 2), error=BADGE_REFUSED)                                  # no marker
    unbadged(('', (marker % T4) + write % 2), error=BADGE_REFUSED)                  # another event's marker
    unbadged(('', (marker % T1) + write % 3), error=BADGE_REFUSED)                  # not the plan's day count
    unbadged(('', (marker % T1) + "UPDATE public.tournaments SET total_days = 2 WHERE id = '%s';" % T1),
             error=BADGE_REFUSED)                                                   # a count without the flag
    unbadged(("UPDATE public.platform_capabilities SET readiness = 'tested'"
              " WHERE capability_id = 'tournament.multi_day.single_flight';", (marker % T1) + write % 2),
             error=BADGE_REFUSED)                                                   # capability withdrawn
    out = unbadged(('', (marker % T1) + write % 2 +
                    " SELECT is_multi_day::text || ':' || total_days FROM public.tournaments WHERE id = '%s';" % T1))
    assert out.splitlines()[-1] == 'true:2', out                                    # exactly what the seal does

    # ---- the five structure columns: refused always ---------------------------
    for target in (T1, T4):
        for column, value in STRUCTURE:
            c.psql("UPDATE public.tournaments SET %s = %s WHERE id = '%s';" % (column, value, target), error=STRUCTURE_REFUSED)
            c.psql("BEGIN; %s UPDATE public.tournaments SET %s = %s WHERE id = '%s'; COMMIT;"
                   % (marker % target, column, value, target), error=STRUCTURE_REFUSED)
    c.psql("INSERT INTO public.tournaments (name, status, day_number) VALUES ('day two', 'REGISTERING', 2);", error=STRUCTURE_REFUSED)

    # ---- a written badge is permanent ------------------------------------------
    for change in ('is_multi_day = false', 'total_days = 1', 'total_days = 3', 'is_multi_day = false, total_days = 1'):
        c.psql("UPDATE public.tournaments SET %s WHERE id = '%s';" % (change, T1), error=BADGE_PERMANENT)
        c.psql("BEGIN; %s UPDATE public.tournaments SET %s WHERE id = '%s'; COMMIT;" % (marker % T1, change, T1),
               error=BADGE_PERMANENT)
    # A whole-row write that names the columns without changing them passes, sealed or not.
    c.psql("UPDATE public.tournaments SET is_multi_day = true, total_days = 2 WHERE id = '%s';" % T1)
    c.psql("UPDATE public.tournaments SET is_multi_day = false, total_days = 1 WHERE id = '%s';" % T4)
    assert c.val("SELECT count(*) FROM public.tournaments WHERE is_multi_day OR total_days > 1") == '1'
    F.ok('badge_refused_without_a_sealed_plan_admitted_with_one_structure_always_refused',
         'spoofed marker, wrong day count, withdrawn capability, INSERT and restart clone refused; badge permanent')

    # ---- what the seal now refuses, on events of its own (rolled back) --------
    def trial(columns, end_level):
        plan = {'time_zone': 'UTC', 'stages': [{'stage_no': 1, 'end_after_level': end_level}, PLAN['stages'][1]]}
        out = c.psql("BEGIN; INSERT INTO public.tournaments (id, name, club_id, status, tournament_type, variant, start_time, %s)"
                     " VALUES ('%s', 'Seal Trial', '%s', 'REGISTERING', 'MTT', 'nlh', now() + interval '1 hour', %s);"
                     " SET LOCAL ROLE service_role;"
                     " SELECT (public.fn_seal_tournament_stage_plan('%s', '%s'::jsonb))::text;"
                     " RESET ROLE;"
                     " SELECT is_multi_day::text || ':' || total_days FROM public.tournaments WHERE id = '%s';"
                     " ROLLBACK;" % (', '.join(columns), MISSING, CLUB, ', '.join(str(v) for v in columns.values()),
                                     MISSING, json.dumps(plan), MISSING)).splitlines()
        return json.loads(out[-2]), out[-1]
    got, badge = trial({'late_reg_levels': 6, 'restart_every_minutes': 60}, 12)
    assert got == {'ok': False, 'reason': 'restart_series_not_multi_day'} and badge == 'false:1', (got, badge)
    # The add-on window is the entry cutoff PLUS addon_levels (20260830212857),
    # so Day 1 ending at level 7 would bag inside it. The old test read max(6, 6, 1) = 6.
    addon = {'late_reg_levels': 6, 'rebuy_levels': 6, 'addon_levels': 1, 'add_on_available': 'true'}
    got, badge = trial(addon, 7)
    assert got.get('reason') == 'entry_window_crosses_day_end' and got.get('entry_levels') == 7 and badge == 'false:1', got
    got, badge = trial(addon, 8)
    assert got.get('ok') is True and badge == 'true:2', (got, badge)
    got, badge = trial({'late_reg_levels': 4, 'add_on_available': 'true'}, 5)     # an add-on with no level count is one level
    assert got.get('entry_levels') == 5 and badge == 'false:1', got
    got, badge = trial({'late_reg_levels': 4, 'rebuy_levels': 6, 'addon_levels': 2}, 8)
    assert got.get('entry_levels') == 8 and badge == 'false:1', got
    got, badge = trial({'late_reg_levels': 4}, 5)                                 # no add-on: the cutoff alone
    assert got.get('ok') is True and badge == 'true:2', (got, badge)
    assert count(c, 'tournament_stage_plans') == '1'
    F.ok('seal_refuses_a_restart_series_and_a_day_end_inside_the_add_on_window',
         'cutoff plus add-on levels; nothing sealed on refusal')


def attention(c, uid, tournament=T1, session=SESSION):
    return as_user(c, uid, "public.fn_operator_stage_attention('%s')" % tournament, session=session)


def a_refused_bag_is_a_durable_blocked_stage(c, bag_call):
    """20261217215729. T1 is day_ending with a current lease. A bag refusal the
    engine will not retry becomes a durable blocked stage with a receipt; the
    operator sees it with its reason; the next owner reopens it and the
    ordinary bag then runs. Nothing moves."""
    source = (MIG / BLOCKED).read_text()
    view_md5 = c.val("SELECT md5(prosrc) FROM pg_proc WHERE oid='public.fn_tournament_stage_view(uuid)'::regprocedure")
    assert view_md5 == '2650a20099c8a0ea5fad095d1d976dbe', view_md5   # production's body, 2026-12-17
    c.psql(source.replace('2650a20099c8a0ea5fad095d1d976dbe', 'changed'), error='MULTI_DAY_STAGE_VIEW_SOURCE_CHANGED')
    c.psql(source)
    proofs = re.findall(r'^-- @live-proof: (.+?)\s*$', source, re.M)
    assert len(proofs) == 6, proofs
    for proof in proofs:
        assert c.val('SELECT (%s)::text' % proof) == 'true', proof
    for name in (SAFETY, CANDIDATE, QUALIFIERS, BADGE):
        for proof in re.findall(r'^-- @live-proof: (.+?)\s*$', (MIG / name).read_text(), re.M):
            assert c.val('SELECT (%s)::text' % proof) == 'true', (name, proof)
    money = "SELECT (SELECT sum(stack) FROM public.table_seats WHERE left_at IS NULL)::text || ':' || (SELECT count(*) FROM public.tournament_stage_bags)"
    before = c.val(money)
    record = "public.fn_record_stage_block('%s', '%s', %d, '%s', '%s'::jsonb)"
    detail = json.dumps({'seats': [{'user_id': USERS[0], 'felt': STACKS[0], 'accepted': None}]})
    for role in ('anon', 'authenticated'):
        c.psql("SET ROLE %s; SELECT %s;" % (role, record % (T1, F.LEASE, 1, 'stack_invalid', detail)), error='permission denied')
        c.psql("SET ROLE %s; SELECT public.fn_reopen_blocked_stage('%s', '%s', 1);" % (role, T1, F.LEASE), error='permission denied')
    assert c.rpc(record % (T1, F.LEASE2, 1, 'stack_invalid', detail))['reason'] == 'lease_lost'
    assert c.rpc(record % (T1, F.LEASE, 1, 'Not A Reason', detail))['reason'] == 'invalid_request'
    assert c.rpc(record % (T1, F.LEASE, 2, 'stack_invalid', detail))['reason'] == 'stage_not_ending'
    assert attention(c, OPERATOR) == {'ok': True, 'tournament_id': T1, 'needs_attention': False}
    first = c.rpc(record % (T1, F.LEASE, 1, 'felt_differs_from_accepted_hand', detail))
    assert first['ok'] and first['replay'] is False and first['stage_state'] == 'blocked', first
    assert c.rpc(record % (T1, F.LEASE, 1, 'felt_differs_from_accepted_hand', detail))['replay'] is True
    second = c.rpc(record % (T1, F.LEASE, 1, 'stack_invalid', detail))
    assert second['ok'] and second['replay'] is False and second['block_id'] != first['block_id'], second
    assert c.val("SELECT state FROM public.tournament_stages WHERE tournament_id='%s' AND stage_no=1" % T1) == 'blocked'
    assert c.val("SELECT count(*) FROM public.tournament_stage_transitions WHERE tournament_id='%s' AND kind='blocked'" % T1) == '2'
    # The receipt is permanent and the stage row is the RPCs' alone.
    c.psql("UPDATE public.tournament_stage_transitions SET facts = '{}' WHERE kind = 'blocked';", error='MULTI_DAY_STAGE')
    c.psql("UPDATE public.tournament_stages SET state = 'day_ending' WHERE tournament_id = '%s';" % T1, error='MULTI_DAY_STAGE_WRITER_REQUIRED')
    # What the operator sees, and nobody else.
    seen = attention(c, OPERATOR)
    assert seen['needs_attention'] is True and seen['stage_no'] == 1 and seen['day_no'] == 1, seen
    assert seen['reason'] == 'stack_invalid' and seen['detail'] == json.loads(detail) and seen['blocked_at'], seen
    for uid in (USERS[0], RAILBIRD, OUTSIDER):
        assert attention(c, uid) == {'ok': False, 'reason': 'not_authorised'}, uid
    assert attention(c, None) == {'ok': False, 'reason': 'not_authenticated'}
    assert attention(c, OPERATOR, session=DEAD_SESSION) == {'ok': False, 'reason': 'session_revoked'}
    assert attention(c, OPERATOR, tournament=MISSING) == {'ok': False, 'reason': 'tournament_not_found'}
    c.psql("SET ROLE anon; SELECT public.fn_operator_stage_attention('%s');" % T1, error='permission denied')
    # A player still sees where the event is.
    got = view(c, USERS[0])
    assert got['current_stage'] == {'stage_no': 1, 'day_no': 1, 'state': 'blocked'}, got['current_stage']
    # The bag is not asked while the stage is blocked; nothing moved.
    held = c.rpc(bag_call)
    assert held['ok'] is False, held
    assert c.val(money) == before
    # The next owner reopens it: a stale lease cannot, the current one can, once.
    reopen = "public.fn_reopen_blocked_stage('%s', '%s', 1)"
    assert c.rpc(reopen % (T1, F.LEASE2))['reason'] == 'lease_lost'
    opened = c.rpc(reopen % (T1, F.LEASE))
    assert opened['ok'] and opened['reopened'] is True and opened['block_id'] == second['block_id'], opened
    again = c.rpc(reopen % (T1, F.LEASE))
    assert again['ok'] and again['reopened'] is False and again['replay'] is True, again
    assert c.rpc("public.fn_reopen_blocked_stage('%s', '%s', 2)" % (T1, F.LEASE))['reason'] == 'stage_not_blocked'
    assert c.val("SELECT state FROM public.tournament_stages WHERE tournament_id='%s' AND stage_no=1" % T1) == 'day_ending'
    assert c.val("SELECT count(*) FROM public.tournament_stage_transitions WHERE tournament_id='%s' AND kind='unblocked'" % T1) == '1'
    assert attention(c, OPERATOR) == {'ok': True, 'tournament_id': T1, 'needs_attention': False}
    assert c.val(money) == before
    F.ok('a_refused_bag_is_a_durable_blocked_stage_the_operator_sees_and_the_next_owner_reopens',
         'lease fenced, receipted, operator-only reason, view keeps the stage, bag held, nothing moved')


SERIES_REFUSED = 'A multi day event cannot repeat'


def sealed_event_never_repeats(c):
    """20261217152718. T1 is sealed and badged, T4 is not. Before the install a
    restart setting could be written on the sealed event (the gap); after it,
    no caller may, while an unsealed event and a cleared setting stay free."""
    source = (MIG / NO_SERIES).read_text()
    # The gap as it was: admitted, rolled back.
    c.psql("BEGIN; UPDATE public.tournaments SET restart_every_minutes = 60 WHERE id = '%s'; ROLLBACK;" % T1)
    # A row that already breaks the rule refuses the install and changes nothing.
    c.psql("BEGIN; SET LOCAL session_replication_role = replica;"
           " UPDATE public.tournaments SET restart_every_minutes = 60 WHERE id = '%s'; COMMIT;" % T1)
    c.psql(source, error='MULTI_DAY_RESTART_SERIES_ALREADY_PRESENT')
    c.psql("BEGIN; SET LOCAL session_replication_role = replica;"
           " UPDATE public.tournaments SET restart_every_minutes = NULL WHERE id = '%s'; COMMIT;" % T1)
    assert c.val("SELECT count(*) FROM pg_proc WHERE proname = 'fn_tournaments_sealed_multi_day_never_repeats'") == '0'
    c.psql(source)
    proofs = re.findall(r'^-- @live-proof: (.+?)\s*$', source, re.M)
    assert len(proofs) == 3, proofs
    for proof in proofs:
        assert c.val('SELECT (%s)::text' % proof) == 'true', proof
    assert '@install-window: daily-maintenance' in source and '@locks: public.tournaments' in source
    # Every caller, the engine's service role included, is refused on the sealed event.
    # Production grants service_role UPDATE of this column and SELECT of the plans (read 2026-12-17).
    c.psql("GRANT SELECT ON public.tournaments TO service_role;"
           " GRANT UPDATE (restart_every_minutes) ON public.tournaments TO service_role;"
           " GRANT SELECT ON public.tournament_stage_plans TO service_role;")
    for minutes in (5, 60, 10080):
        c.psql("UPDATE public.tournaments SET restart_every_minutes = %d WHERE id = '%s';" % (minutes, T1), error=SERIES_REFUSED)
        c.psql("SET ROLE service_role; UPDATE public.tournaments SET restart_every_minutes = %d WHERE id = '%s';"
               % (minutes, T1), error=SERIES_REFUSED)
    # A plan without a badge is refused too (badge taken off for the test only, rolled back).
    c.psql("BEGIN; SET LOCAL session_replication_role = replica;"
           " UPDATE public.tournaments SET is_multi_day = false, total_days = 1 WHERE id = '%s';"
           " SET LOCAL session_replication_role = origin;"
           " UPDATE public.tournaments SET restart_every_minutes = 60 WHERE id = '%s'; COMMIT;" % (T1, T1),
           error=SERIES_REFUSED)
    # The other order: a series set first cannot be badged by the seal's own write.
    c.psql("BEGIN; SET LOCAL session_replication_role = replica;"
           " UPDATE public.tournaments SET is_multi_day = false, total_days = 1, restart_every_minutes = 60 WHERE id = '%s';"
           " SET LOCAL session_replication_role = origin;"
           " SELECT set_config('app.multi_day_stage_seal', '%s', true);"
           " UPDATE public.tournaments SET is_multi_day = true, total_days = 2 WHERE id = '%s'; COMMIT;" % (T1, T1, T1),
           error=SERIES_REFUSED)
    # Clearing or zeroing the setting, and any unrelated edit, pass on the sealed event.
    c.psql("UPDATE public.tournaments SET restart_every_minutes = NULL WHERE id = '%s';" % T1)
    c.psql("UPDATE public.tournaments SET restart_every_minutes = 0 WHERE id = '%s';" % T1)
    c.psql("UPDATE public.tournaments SET restart_every_minutes = NULL WHERE id = '%s';" % T1)
    # An unsealed, unbadged event may still become a series (rolled back).
    c.psql("BEGIN; UPDATE public.tournaments SET restart_every_minutes = 60 WHERE id = '%s'; ROLLBACK;" % T4)
    assert c.val("SELECT count(*) FROM public.tournaments WHERE COALESCE(restart_every_minutes, 0) > 0"
                 " AND (is_multi_day OR total_days > 1)") == '0'
    F.ok('a_sealed_multi_day_event_never_becomes_a_restart_series',
         'edit after the seal refused for every caller; plan alone refuses; seal over a series refused; unsealed free')


EVENT = 'a1000000-0000-4000-8000-0000000000e1'     # the two-day event
CONTROL = 'a1000000-0000-4000-8000-0000000000e2'   # the same field, one session
NEVER = 'a1000000-0000-4000-8000-0000000000e3'     # REGISTERING, to prove the launch-only triggers are armed
EVENT_LEASE = 'b1000000-0000-4000-8000-0000000000e1'
MONEY_COLUMNS = ('prize_pool', 'total_rake', 'bounty_pool', 'guaranteed_prize', 'payout_structure',
                 'prize_pool_finalized', 'current_players', 'starting_chips', 'late_reg_levels', 'rebuy_levels',
                 'addon_levels', 'club_id', 'union_id', 'day_number', 'parent_tournament_id', 'flight_number')


def money_image(c, tournament):
    return c.val("SELECT jsonb_build_object(%s)::text FROM public.tournaments t WHERE t.id = '%s'"
                 % (', '.join("'%s', t.%s" % (k, k) for k in MONEY_COLUMNS), tournament))


def roster_image(c, tournament):
    return c.val("SELECT jsonb_agg(jsonb_build_array(user_id, chips, status, current_bounty, rebuys, add_on) ORDER BY user_id)::text"
                 " FROM public.tournament_players WHERE tournament_id = '%s'" % tournament)


def felt(c, tournament):
    return c.val("SELECT count(*) || ':' || COALESCE(sum(s.stack), 0)::bigint FROM public.table_seats s"
                 " JOIN public.tables t ON t.id = s.table_id WHERE t.tournament_id = '%s' AND s.left_at IS NULL" % tournament)


def play_day_one(c, tournament, tables, hand_base, lease=None):
    """The launch stand-in of the foundation harness, for any event: RUNNING at
    the end of level 12, six entries (one a horse), every stack equal to its
    last accepted hand."""
    sql = ["BEGIN;", "SET LOCAL session_replication_role = replica;",
           "UPDATE public.tournaments SET status='RUNNING', started_at=now()-interval '3 hours', current_level=12,"
           " level_started_at=now()-interval '20 minutes', blind_level_state='{\"index\":12,\"small_blind\":300,\"big_blind\":600,\"ante\":600}'"
           " WHERE id = '%s';" % tournament,
           "INSERT INTO public.tournament_launch_receipts (tournament_id, launch_id, started_at, completed_at, lease_generation)"
           " VALUES ('%s', gen_random_uuid(), now()-interval '3 hours', now()-interval '3 hours', gen_random_uuid());" % tournament]
    for tid in tables:
        sql.append("INSERT INTO public.tables (id, tournament_id, club_id, status, current_players, name)"
                   " VALUES ('%s','%s','%s','running',3,'Day 1');" % (tid, tournament, CLUB))
    for i, uid in enumerate(USERS):
        horse = "'%s'" % uid if uid == HORSE else 'NULL'
        sql.append("INSERT INTO public.tournament_players (tournament_id, user_id, username, chips, status, table_id, seat_number, current_bounty, club_id)"
                   " VALUES ('%s','%s','player%d',%d,'playing','%s',%d,%d,'%s');"
                   % (tournament, uid, i, STACKS[i], tables[i // 3], (i % 3) + 1, 100 + i, CLUB))
        sql.append("INSERT INTO public.table_seats (table_id, seat_number, user_id, stack, status, horse_id, club_id)"
                   " VALUES ('%s',%d,'%s',%d,'active',%s,'%s');" % (tables[i // 3], (i % 3) + 1, uid, STACKS[i], horse, CLUB))
    sql.append("INSERT INTO public.tournament_players (tournament_id, user_id, username, chips, status, current_bounty)"
               " VALUES ('%s','%s','busted',0,'eliminated',0);" % (tournament, ELIMINATED))
    for t_index, tid in enumerate(tables):
        written = {USERS[t_index * 3 + k]: STACKS[t_index * 3 + k] for k in range(3)}
        sql.append("INSERT INTO public.hand_atomic_commits (table_id, hand_number, hand_id, payload_hash, stack_result)"
                   " VALUES ('%s', %d, gen_random_uuid(), repeat('c',64), '%s');"
                   % (tid, hand_base + t_index, json.dumps({'success': True, 'written': written})))
        sql.append("INSERT INTO public.hand_state_snapshots (table_id, hand_number, is_complete) VALUES ('%s', 201, true);" % tid)
    if lease:
        sql.append("INSERT INTO public.engine_tournament_leases (tournament_id, instance_id, lease_generation, protocol_version, heartbeat_at)"
                   " VALUES ('%s','engine-r6','%s',2,clock_timestamp());" % (tournament, lease))
    sql.append("COMMIT;")
    c.psql('\n'.join(sql))


def verify_two_day_run_against_one_session_control(c):
    """One event bagged after level 12 and resumed, beside a control with the
    same entries that never stops. The stage transitions may move every stack
    off the felt and back; they may not move a chip, a bounty head, the pool,
    the rake or the payout table, and they may not launch the event again."""
    F.set_capability(c, 'deployed', 5)
    day1 = ['d3000000-0000-4000-8000-00000000000%d' % n for n in (1, 2)]
    day2 = ['d3000000-0000-4000-8000-00000000000%d' % n for n in (3, 4)]
    control_tables = ['d3000000-0000-4000-8000-00000000000%d' % n for n in (5, 6)]
    for tid, name in ((EVENT, 'Two Day R6'), (CONTROL, 'One Session Control'), (NEVER, 'Never Launched R6')):
        c.psql("INSERT INTO public.tournaments (id, name, club_id, status, tournament_type, variant, start_time,"
               " late_reg_levels, rebuy_levels, addon_levels, add_on_available, prize_pool, total_rake, bounty_pool,"
               " guaranteed_prize, payout_structure, current_players)"
               " VALUES ('%s', '%s', '%s', 'REGISTERING', 'MTT', 'nlh', now() + interval '1 hour', 6, 6, 1, true,"
               " 6000, 600, 615, 5000, '[{\"place\":1,\"percentage\":65},{\"place\":2,\"percentage\":35}]', 6);" % (tid, name, CLUB))
    plan = {'time_zone': 'America/Chicago',
            'stages': [{'stage_no': 1, 'end_after_level': 12}, {'stage_no': 2, 'scheduled_start_utc': '2099-01-01T17:00:00Z'}]}
    sealed = c.rpc("public.fn_seal_tournament_stage_plan('%s', '%s'::jsonb)" % (EVENT, json.dumps(plan)))
    assert sealed['ok'] and sealed['stage_count'] == 2, sealed
    assert c.val("SELECT is_multi_day::text || ':' || total_days FROM public.tournaments WHERE id='%s'" % EVENT) == 'true:2'
    assert c.val("SELECT is_multi_day::text || ':' || total_days FROM public.tournaments WHERE id='%s'" % CONTROL) == 'false:1'
    # Every plan in the database carries the badge, the staged-create event included (one transaction).
    assert c.val("SELECT count(*) FROM public.tournament_stage_plans p JOIN public.tournaments t ON t.id = p.tournament_id"
                 " WHERE t.is_multi_day IS NOT TRUE OR t.total_days IS DISTINCT FROM p.stage_count") == '0'
    assert c.val("SELECT count(*) FROM public.tournaments t WHERE (t.is_multi_day OR t.total_days > 1)"
                 " AND NOT EXISTS (SELECT 1 FROM public.tournament_stage_plans p WHERE p.tournament_id = t.id)") == '0'

    play_day_one(c, EVENT, day1, 1000300, EVENT_LEASE)
    play_day_one(c, CONTROL, control_tables, 1000400)
    total = sum(STACKS)
    assert felt(c, EVENT) == felt(c, CONTROL) == '6:%d' % total
    money_before, roster_before = money_image(c, EVENT), roster_image(c, EVENT)
    assert roster_before == roster_image(c, CONTROL)
    assert json.loads(money_before) == json.loads(money_image(c, CONTROL))

    # ---- the launch-only authorities, as production runs them -----------------
    c.psql("CREATE TABLE public.harness_rank_calls (tournament_id uuid, at timestamptz DEFAULT clock_timestamp());"
           " CREATE FUNCTION public.fn_rank_survivors(p_tournament_id uuid) RETURNS integer LANGUAGE plpgsql AS $r$"
           " BEGIN INSERT INTO public.harness_rank_calls (tournament_id) VALUES (p_tournament_id); RETURN 0; END $r$;")
    for file_name, name, production_md5 in LAUNCH_ONLY:
        # Production's registry already lists these; the harness guard asks the same question.
        c.psql("INSERT INTO public.ca_money_rpc_registry (proname, status, notes)"
               " VALUES ('%s', 'approved', 'production function loaded by the harness') ON CONFLICT DO NOTHING;" % name)
        c.psql("SET check_function_bodies = off; " + F.function_source(file_name, name))
        got = c.val("SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.%s()'::regprocedure" % name)
        assert got == production_md5, (name, got, production_md5)
    # Attached exactly as production attaches them (pg_get_triggerdef, read 2026-12-17).
    c.psql("CREATE TRIGGER trg_tournaments_start_readiness BEFORE UPDATE OF status ON public.tournaments"
           " FOR EACH ROW EXECUTE FUNCTION public.fn_guard_tournament_start_readiness();"
           " CREATE TRIGGER zz_ca_fund_overlay_on_lock BEFORE UPDATE OF status ON public.tournaments"
           " FOR EACH ROW EXECUTE FUNCTION public.fn_ca_fund_overlay_on_lock();"
           " CREATE TRIGGER tournaments_rank_before_complete BEFORE UPDATE ON public.tournaments FOR EACH ROW"
           " WHEN (NEW.status = 'COMPLETED' AND OLD.status IS DISTINCT FROM 'COMPLETED')"
           " EXECUTE FUNCTION public.trg_tournaments_rank_before_complete();")
    # Armed: a real launch reaches both bodies. This fixture has no clubs table and
    # no payout-terms function, so each one stops at its first read past its entry test.
    c.psql("UPDATE public.tournaments SET status='RUNNING' WHERE id='%s';" % NEVER, error='clubs')
    c.psql("BEGIN; ALTER TABLE public.tournaments DISABLE TRIGGER trg_tournaments_start_readiness;"
           " UPDATE public.tournaments SET status='RUNNING' WHERE id='%s'; ROLLBACK;" % NEVER,
           error='fn_tournament_payout_terms_committed_v1')

    # ---- Day 1 ends, the field is bagged ----------------------------------------
    def beat():
        c.psql("UPDATE public.engine_tournament_leases SET heartbeat_at = clock_timestamp() WHERE tournament_id='%s';" % EVENT)
    marks = c.psql("SELECT table_id, max(hand_number) FROM public.hand_atomic_commits WHERE table_id IN ('%s','%s') GROUP BY 1 ORDER BY 1;"
                   % tuple(day1)).splitlines()
    marks = json.dumps([{'table_id': r.split('|')[0], 'last_hand_number': int(r.split('|')[1])} for r in marks])
    beat()
    assert c.rpc("public.fn_begin_stage_end('%s', '%s', 1, 12)" % (EVENT, EVENT_LEASE))['ok']
    bag = c.rpc("public.fn_bag_tournament_stage('%s', '%s', 1, '%s'::jsonb)" % (EVENT, EVENT_LEASE, marks))
    assert bag['ok'] and bag['players'] == 6 and float(bag['total_chips']) == total, bag
    assert c.val("SELECT status FROM public.tournaments WHERE id='%s'" % EVENT) == 'BAGGED'
    assert felt(c, EVENT) == '0:0'
    bags = c.val("SELECT count(*) || ':' || sum(stack)::bigint || ':' || sum(bounty_head)::bigint FROM public.tournament_stage_bags WHERE tournament_id='%s'" % EVENT)
    assert bags == '6:%d:%d' % (total, sum(100 + i for i in range(6))), bags
    assert roster_image(c, EVENT) == roster_before, 'the bag changed a chip count, a bounty head or a roster status'
    assert money_image(c, EVENT) == money_before, 'the bag changed the pool, the rake or the payout table'
    # One qualification per player, no second one whatever the caller.
    assert c.val("SELECT count(*) || ':' || count(DISTINCT user_id) FROM public.tournament_qualification_entitlements"
                 " WHERE tournament_id='%s' AND state IN ('active','consumed')" % EVENT) == '6:6'
    # A bagged event is not cancellable, with or without the cancel paths' own claims.
    for target in ('CANCELLED', 'COMPLETED', 'COMPLETING'):
        c.psql("UPDATE public.tournaments SET status='%s' WHERE id='%s';" % (target, EVENT), error='TOURNAMENT_BAGGED_LEAVES_ONLY_BY_STAGE_RESUME')
    c.psql("BEGIN; SELECT set_config('app.managed_game_lifecycle', 'on', true);"
           " UPDATE public.tournaments SET status='CANCELLED' WHERE id='%s'; COMMIT;" % EVENT,
           error='TOURNAMENT_BAGGED_LEAVES_ONLY_BY_STAGE_RESUME')
    assert c.val("SELECT count(*) FROM public.harness_rank_calls") == '0'
    F.ok('a_bagged_event_keeps_every_chip_and_cannot_be_cancelled_or_completed',
         '6 bags, %s chips, pool, rake and payout table unchanged' % format(total, ','))

    # ---- Day 2: resume -------------------------------------------------------------
    moved = c.rpc("public.fn_reschedule_tournament_stage('%s', 2, clock_timestamp() + interval '2 seconds', 1, 'start now')" % EVENT)
    assert moved['ok'], moved
    time.sleep(2.5)
    for tid in day2:
        c.psql("INSERT INTO public.tables (id, tournament_id, club_id, status, name) VALUES ('%s','%s','%s','waiting','Day 2');" % (tid, EVENT, CLUB))
    beat()
    level = json.dumps({'index': 13, 'small_blind': 400, 'big_blind': 800, 'ante': 800, 'duration_ms': 1200000})
    resume = 'f3000000-0000-4000-8000-000000000001'
    began = c.rpc("public.fn_begin_stage_resume('%s', 2, '%s', %d, '%s', '%s'::jsonb)"
                  % (EVENT, resume, moved['schedule_generation'], EVENT_LEASE, level))
    assert began['ok'], began
    entitlements = c.psql("SELECT id FROM public.tournament_qualification_entitlements WHERE tournament_id='%s' ORDER BY id;" % EVENT).splitlines()
    assert len(entitlements) == 6
    for n, ent in enumerate(entitlements):
        seat = "public.fn_seat_stage_entitlement('%s', '%s', '%s', '%s', '%s', %d)" % (
            EVENT, resume, EVENT_LEASE, ent, day2[n % 2], n // 2 + 1)
        first = c.rpc(seat)
        assert first['ok'] and first['replay'] is False, first
        again = c.rpc(seat)                       # the same chair, answered from its receipt
        assert again['ok'] and again['replay'] is True, again
        other = c.rpc(seat.replace("%d)" % (n // 2 + 1), "9)"))   # a second chair for the same qualification
        assert other.get('ok') is not True or other.get('replay') is True, other
    assert felt(c, EVENT) == '6:%d' % total, felt(c, EVENT)
    done = c.rpc("public.fn_complete_stage_resume('%s', '%s', '%s')" % (EVENT, resume, EVENT_LEASE))
    assert done['ok'] and done['replay'] is False, done
    assert c.val("SELECT status FROM public.tournaments WHERE id='%s'" % EVENT) == 'RUNNING'

    # BAGGED -> RUNNING passed through the real readiness and overlay bodies without
    # either acting (either would have raised, as the launch above did), and ranked nobody.
    assert c.val("SELECT count(*) FROM public.harness_rank_calls") == '0'
    assert money_image(c, EVENT) == money_before, 'the resume changed the pool, the rake or the payout table'
    assert json.loads(money_image(c, EVENT)) == json.loads(money_image(c, CONTROL))
    assert roster_image(c, EVENT) == roster_before == roster_image(c, CONTROL)
    assert felt(c, EVENT) == felt(c, CONTROL) == '6:%d' % total
    assert c.val("SELECT count(*) FROM public.table_seats s JOIN public.tables t ON t.id = s.table_id"
                 " JOIN public.tournament_stage_bags b ON b.tournament_id = t.tournament_id AND b.user_id = s.user_id"
                 " WHERE t.tournament_id = '%s' AND s.left_at IS NULL AND s.stack = b.stack"
                 " AND s.horse_id IS NOT DISTINCT FROM b.seat_horse_id" % EVENT) == '6'
    assert c.val("SELECT count(*) FROM public.tournament_qualification_entitlements WHERE tournament_id='%s' AND state='consumed'" % EVENT) == '6'
    assert c.val("SELECT count(*) FROM public.tournament_launch_receipts WHERE tournament_id='%s'" % EVENT) == '1'
    F.ok('resume_fires_neither_readiness_overlay_nor_rank_and_matches_the_one_session_control',
         'same entries, pool, rake, payout table and bounty heads; bag sum = felt sum = resume sum = %s' % format(total, ','))

    # ---- the finish ranks once, for either event ------------------------------------
    for tid in (CONTROL, EVENT):
        c.psql("UPDATE public.tournaments SET status='COMPLETED' WHERE id='%s';" % tid)
    assert c.val("SELECT string_agg(n::text, ',' ORDER BY tournament_id) FROM (SELECT tournament_id, count(*) n"
                 " FROM public.harness_rank_calls GROUP BY 1) x") == '1,1'
    F.ok('a_two_day_event_is_ranked_once_at_its_real_finish', 'control once, two-day event once')
    c.psql("DROP TRIGGER trg_tournaments_start_readiness ON public.tournaments;"
           " DROP TRIGGER zz_ca_fund_overlay_on_lock ON public.tournaments;"
           " DROP TRIGGER tournaments_rank_before_complete ON public.tournaments;")


def verify_creation_replay(c):
    request = 'a7000000-0000-4000-8000-0000000000cc'

    def create(key=request, actor=OPERATOR, plan=PLAN, name='Receipt', session=SESSION):
        call = "public.fn_create_staged_tournament_request('%s','%s'::jsonb,'%s','%s','%s'::jsonb)" % (
            CLUB, json.dumps({'name': name}), key, actor, json.dumps(plan))
        return as_user(c, actor, call, session)

    def state():
        return c.val("SELECT (SELECT count(*) FROM public.tournaments),"
                     " (SELECT count(*) FROM smarter_private.tournament_create_receipts),"
                     " (SELECT count(*) FROM public.tournament_stage_plans),"
                     " (SELECT count(*) FROM public.tournament_stage_transitions)")

    original = create()
    assert original['request_state'] == 'accepted' and original['stage_plan']['replay'] is False, original
    expected_replay = create()
    assert expected_replay['stage_plan']['replay'] is True
    expected = state()
    F.set_capability(c, 'tested', 4)
    replay = create()
    assert replay == expected_replay, replay
    assert create(name='Other')['error'] == 'tournament_request_payload_changed'
    assert create(plan=dict(PLAN, time_zone='UTC'))['error'] == 'tournament_request_payload_changed'
    assert create(session=DEAD_SESSION)['error'] == 'not_authenticated'
    c.psql("INSERT INTO public.harness_game_creators VALUES ('%s','%s');" % (CLUB, OUTSIDER))
    assert create(actor=OUTSIDER)['error'] == 'not_authorised'
    fresh = create(key='a7000000-0000-4000-8000-0000000000dd')
    assert fresh['reason'] == 'capability_unavailable' and fresh['request_state'] == 'not_created', fresh
    event = original['tournament_id']
    c.psql("UPDATE public.tournaments SET status='CANCELLED' WHERE id='%s'" % event)
    assert c.rpc("public.fn_can_continue_multi_day('%s')" % event) is False
    assert create() == expected_replay
    assert c.val("SELECT status FROM public.tournaments WHERE id='%s'" % event) == 'CANCELLED'
    assert state() == expected
    F.ok('withdrawal_replays_only_exact_accepted_creation_without_admitting_new_events')


if __name__ == '__main__':
    sys.exit(main())
