#!/usr/bin/env python3
"""The bounty proof reads its unit once per head (20261217193927): equal results.

Installs fn_bounty_obligation_has_complete_marker, fn_tournament_has_unsettled_bounties
and fn_tournament_has_pending_bounty_work byte for byte as production holds them
(the 2026-12-03 bootstrap dump; their definition hashes are asserted), with the
real money-unit helpers, on a throwaway PostgreSQL 17 cluster. Every fixture
obligation and event is answered by all three before the migration and again
after it; the answers must be identical, no row of any table may change, a
failure in the middle must restore all three functions and a replay must refuse.
Also counts how often the unit helper runs per marker call, before and after.
Never touches production.
"""
import argparse
import itertools
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
MIGRATION = ROOT / 'supabase/migrations/20261217193927_the_bounty_proof_reads_its_unit_once_per_head.sql'
BOOTSTRAP = ROOT / 'supabase/bootstrap/pokeriq-20261203.sql'
PRODUCTION = {
    'fn_bounty_obligation_has_complete_marker(uuid)': '11700b51aab5116d79a8dc0078242def',
    'fn_tournament_has_unsettled_bounties(uuid)': '07207dda8aa94d891e1a0fca3bc4d9e6',
    'fn_tournament_has_pending_bounty_work(uuid)': 'a5747073f2ac6be9882614cc67fc24c7',
}
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--pg-bin', default=os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
parser.add_argument('--output', type=Path)
args = parser.parse_args()
pg = Path(args.pg_bin)
parent = os.environ.get('TMPDIR') or os.environ.get('RUNNER_TEMP') or tempfile.gettempdir()
checks = []


def check(condition, label):
    if not condition:
        raise AssertionError(label)
    checks.append(label)


def dump_function(name):
    """One CREATE FUNCTION statement from the production bootstrap dump."""
    lines = BOOTSTRAP.read_text().splitlines()
    start = next(i for i, line in enumerate(lines) if line.startswith(f'CREATE FUNCTION public.{name}('))
    end = next(i for i in range(start, len(lines)) if lines[i] in ('$$;', '$_$;'))
    return '\n'.join(lines[start:end + 1]) + '\n'


def uid(n):
    return f'00000000-0000-0000-0000-{n:012d}'


with tempfile.TemporaryDirectory(prefix='bounty-proof-unit-once-', dir=parent) as folder:
    scratch = Path(folder)

    def run(tool, *arguments, source=None, check_rc=True):
        result = subprocess.run([str(pg / tool), *arguments], input=source, text=True, capture_output=True, timeout=180)
        if check_rc and result.returncode:
            raise RuntimeError(result.stdout + result.stderr)
        return result

    version = run('postgres', '--version').stdout
    major = int(re.search(r'\b(\d+)\.', version).group(1))
    check(major >= 17 or os.environ.get('BOUNTY_PROOF_ALLOW_OLDER_PG') == '1', 'PostgreSQL 17 cluster')
    run('initdb', '-D', str(scratch / 'data'), '-A', 'trust', '--no-locale', '-E', 'UTF8', '-U', 'postgres')
    with socket.socket() as reserve:
        reserve.bind(('127.0.0.1', 0))
        port = str(reserve.getsockname()[1])
    run('pg_ctl', '-D', str(scratch / 'data'), '-l', str(scratch / 'server.log'), '-w', '-o',
        f"-h 127.0.0.1 -p {port} -c unix_socket_directories='' -c track_functions=all", 'start')
    try:
        def sql(source, check_rc=True):
            return run('psql', '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', port,
                       '-d', 'postgres', '-U', 'postgres', source=source, check_rc=check_rc)

        def value(source):
            return sql(source).stdout.strip()

        sql('''CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated;
CREATE TABLE public.clubs(id uuid PRIMARY KEY, asset text, is_platform boolean, union_id uuid);
CREATE TABLE public.tournaments(id uuid PRIMARY KEY, club_id uuid NOT NULL REFERENCES public.clubs);
CREATE TABLE public.tournament_bounty_obligations(id uuid PRIMARY KEY, tournament_id uuid NOT NULL,
  mode text NOT NULL, head_amount numeric(20,2) NOT NULL, knocker_user_id uuid NOT NULL,
  claimants jsonb NOT NULL CHECK (jsonb_typeof(claimants)='array'), state text NOT NULL, settled_at timestamptz);
CREATE INDEX ON public.tournament_bounty_obligations(tournament_id, state);
CREATE TABLE public.tournament_bounty_awards(id uuid PRIMARY KEY, tournament_id uuid NOT NULL,
  bounty_obligation_id uuid, amount_cents bigint NOT NULL, status text NOT NULL);
CREATE INDEX ON public.tournament_bounty_awards(bounty_obligation_id);
CREATE TABLE public.tournament_bounty_award_recipients(id uuid PRIMARY KEY, award_id uuid NOT NULL,
  user_id uuid NOT NULL, amount_cents bigint NOT NULL CHECK (amount_cents>=0), paid_at timestamptz);
CREATE INDEX ON public.tournament_bounty_award_recipients(award_id);
CREATE TABLE public.tournament_bounties(id bigserial PRIMARY KEY, bounty_obligation_id uuid,
  collector_player_id uuid NOT NULL, bounty_amount numeric(20,2) NOT NULL, added_to_collector_bounty numeric(20,2) DEFAULT 0);
CREATE INDEX ON public.tournament_bounties(bounty_obligation_id);
''')
        for helper in ('fn_ca_tournament_unit_cents', 'fn_ca_unit_floor_cents'):
            sql(dump_function(helper))
        for signature in PRODUCTION:
            sql(dump_function(signature.split('(')[0]))
            sql(f'REVOKE ALL ON FUNCTION public.{signature} FROM PUBLIC, anon, authenticated;'
                f'GRANT EXECUTE ON FUNCTION public.{signature} TO service_role;')
        hashes = {s: value(f"SELECT md5(pg_get_functiondef('public.{s}'::regprocedure))") for s in PRODUCTION}
        check(hashes == PRODUCTION, 'the three functions are byte for byte the ones production holds')

        # ---- fixtures -------------------------------------------------------
        chip_club, diamond_club = uid(900001), uid(900002)
        sql(f"INSERT INTO clubs VALUES('{chip_club}','chips',false,NULL),('{diamond_club}','diamonds',true,NULL);")
        statements = []
        counter = itertools.count(1000)
        events = []

        def floor_unit(cents, unit):
            return 0 if cents <= 0 else (cents // unit) * unit

        def event(unit):
            t = uid(next(counter))
            statements.append(f"INSERT INTO tournaments VALUES('{t}','{diamond_club if unit == 100 else chip_club}');")
            events.append(t)
            return t

        def obligation(t, mode, head_cents, claimants, state='settled', fresh=True):
            o = uid(next(counter))
            claim = json.dumps([{'user_id': c, 'weight': 1} for c in claimants])
            settled = 'NULL' if state == 'pending' else ("now()+interval '1 day'" if fresh else "now()-interval '1 day'")
            statements.append(
                f"INSERT INTO tournament_bounty_obligations VALUES('{o}','{t}','{mode}',{head_cents}/100.0,"
                f"'{claimants[0] if claimants else uid(1)}','{claim}','{state}',{settled});")
            return o

        def bounty(o, collector, amount, added):
            statements.append(f"INSERT INTO tournament_bounties(bounty_obligation_id,collector_player_id,bounty_amount,added_to_collector_bounty) "
                              f"VALUES('{o}','{collector}',{amount}/100.0,{added}/100.0);")

        def head_rows(mode, head, unit, claimants):
            n = len(claimants)
            ordered = sorted(claimants)
            rows = []
            for i, c in enumerate(ordered, 1):
                share = floor_unit(head // n, unit) if i < n else head - floor_unit(head // n, unit) * (n - 1)
                added = share - floor_unit(int(share / 2.0), unit) if mode == 'pko' else 0
                rows.append([c, share, added])
            return rows

        corruptions = ['exact', 'cent_off', 'half_off', 'missing', 'outsider', 'extra', 'sum_off', 'pending', 'stale_old']
        claimant_sets = [[uid(11)], [uid(12), uid(11)], [uid(13), uid(11), uid(12)], [uid(14), uid(12), uid(13), uid(11)]]
        for unit, mode, head, claimants, corruption in itertools.product(
                (1, 100), ('regular', 'pko'), (1, 7, 11, 100, 1101, 2500, 10001), claimant_sets, corruptions):
            t = event(unit)
            state = 'pending' if corruption == 'pending' else 'settled'
            o = obligation(t, mode, head, claimants, state=state, fresh=corruption != 'stale_old')
            rows = head_rows(mode, head, unit, claimants)
            if corruption == 'cent_off':
                rows[-1][1] += 1
            if corruption == 'half_off' and mode == 'pko':
                rows[0][2] += 1
            if corruption == 'missing':
                rows = rows[:-1] if len(rows) > 1 else []
            if corruption == 'outsider':
                rows[0][0] = uid(99)
            if corruption == 'sum_off':
                rows[0][1] += 100
                rows[-1][1] -= 100
            for c, share, added in rows:
                if share > 0 or corruption == 'exact':
                    bounty(o, c, share, added)
            if corruption == 'extra':
                bounty(o, uid(98), 1, 0)

        mystery_cases = ['exact_whole', 'exact_cent', 'unpaid', 'wrong_cut', 'outsider', 'revealed', 'rebound', 'open_award', 'extra_zero']
        for unit, total, claimants, case in itertools.product((1, 100), (100, 1100, 1101, 2500), claimant_sets, mystery_cases):
            t = event(unit)
            o = obligation(t, 'mystery_chest', total, claimants)
            a = uid(next(counter))
            n = len(claimants)
            cut = max(100, unit) if case != 'exact_cent' else unit
            ordered = sorted(claimants)
            shares = []
            for i, c in enumerate(ordered, 1):
                if cut == 1:
                    share = total // n + (1 if i <= total % n else 0)
                else:
                    base = floor_unit(total // n, cut)
                    share = base + (total - base * n if i == 1 else 0)
                shares.append([c, share])
            if case == 'wrong_cut' and n > 1:
                shares[0][1] -= 1
                shares[1][1] += 1
            if case == 'outsider':
                shares[-1][0] = uid(97)
            status = 'revealed' if case == 'revealed' else 'completed'
            bound = uid(96) if case == 'rebound' else o
            statements.append(f"INSERT INTO tournament_bounty_awards VALUES('{a}','{t}','{bound}',{total},'{status}');")
            for j, (c, share) in enumerate(shares):
                paid = 'NULL' if case == 'unpaid' and j == 0 else 'now()'
                statements.append(f"INSERT INTO tournament_bounty_award_recipients VALUES('{uid(next(counter))}','{a}','{c}',{share},{paid});")
            if case == 'extra_zero':
                statements.append(f"INSERT INTO tournament_bounty_award_recipients VALUES('{uid(next(counter))}','{a}','{uid(95)}',0,now());")
            if case == 'open_award':
                statements.append(f"INSERT INTO tournament_bounty_awards VALUES('{uid(next(counter))}','{t}',NULL,1,'reserved');")

        # Events holding many heads at once, as a real field does.
        for unit in (1, 100):
            t = event(unit)
            for k, (mode, head, claimants) in enumerate(itertools.product(('regular', 'pko'), (11, 1101, 2500), claimant_sets)):
                o = obligation(t, mode, head, claimants, fresh=k % 2 == 0)
                for c, share, added in head_rows(mode, head, unit, claimants):
                    if share > 0:
                        bounty(o, c, share, added)
        sql('\n'.join(statements))
        check(value("SELECT count(*) FROM tournament_bounty_obligations") == str(len([s for s in statements if 'tournament_bounty_obligations' in s])), 'fixtures loaded')

        answers = '''SELECT jsonb_build_object(
 'marker', (SELECT jsonb_object_agg(o.id, fn_bounty_obligation_has_complete_marker(o.id)) FROM tournament_bounty_obligations o),
 'missing_obligation', fn_bounty_obligation_has_complete_marker('%s'),
 'unsettled', (SELECT jsonb_object_agg(t.id, fn_tournament_has_unsettled_bounties(t.id)) FROM tournaments t),
 'pending', (SELECT jsonb_object_agg(t.id, fn_tournament_has_pending_bounty_work(t.id)) FROM tournaments t))''' % uid(424242)
        snapshot = '''SELECT md5(jsonb_build_array(
 (SELECT jsonb_agg(x ORDER BY x.id) FROM tournament_bounty_obligations x),
 (SELECT jsonb_agg(x ORDER BY x.id) FROM tournament_bounty_awards x),
 (SELECT jsonb_agg(x ORDER BY x.id) FROM tournament_bounty_award_recipients x),
 (SELECT jsonb_agg(x ORDER BY x.id) FROM tournament_bounties x),
 (SELECT jsonb_agg(x ORDER BY x.id) FROM tournaments x),
 (SELECT jsonb_agg(x ORDER BY x.id) FROM clubs x))::text)'''
        metadata = '''SELECT jsonb_agg(to_jsonb(p)-'prosrc' ORDER BY p.oid) FROM pg_proc p WHERE p.oid IN (
 'fn_bounty_obligation_has_complete_marker(uuid)'::regprocedure,
 'fn_tournament_has_unsettled_bounties(uuid)'::regprocedure,
 'fn_tournament_has_pending_bounty_work(uuid)'::regprocedure)'''
        unit_calls = '''SELECT COALESCE((SELECT calls FROM pg_stat_user_functions WHERE funcid='fn_ca_tournament_unit_cents(uuid)'::regprocedure),0)'''
        marker_calls = '''SELECT COALESCE((SELECT calls FROM pg_stat_user_functions WHERE funcid='fn_bounty_obligation_has_complete_marker(uuid)'::regprocedure),0)'''

        def unit_calls_per_marker():
            # One session: reset, ask every marker once, read the counters.
            out = value(f"SELECT pg_stat_reset(); SELECT pg_stat_clear_snapshot();\n"
                        f"SELECT count(*) FROM tournament_bounty_obligations o WHERE fn_bounty_obligation_has_complete_marker(o.id) IS NOT NULL;\n"
                        f"SELECT pg_stat_force_next_flush();\n"
                        f"SELECT pg_stat_clear_snapshot();\n{unit_calls};\n{marker_calls};").split('\n')
            return int(out[-2]) / int(out[-1])

        before = json.loads(value(answers))
        rows_before, meta_before = value(snapshot), value(metadata)
        verdicts = list(before['marker'].values())
        check(verdicts.count(True) >= 50 and verdicts.count(False) >= 50, 'fixtures hold complete and incomplete heads')
        check(list(before['unsettled'].values()).count(True) >= 50 and list(before['unsettled'].values()).count(False) >= 20, 'events hold settled and unsettled fields')
        check(list(before['pending'].values()).count(True) >= 20 and list(before['pending'].values()).count(False) >= 20, 'events hold open and closed sweep gates')
        ratio_before = unit_calls_per_marker()

        # ---- a failure in the middle restores all three -------------------------
        sql('''CREATE FUNCTION refuse_gate_rewrite() RETURNS event_trigger LANGUAGE plpgsql AS $$BEGIN
 IF position('AS unit OFFSET 0) u' in pg_get_functiondef('public.fn_tournament_has_pending_bounty_work(uuid)'::regprocedure))>0 THEN
  RAISE EXCEPTION 'injected_gate_failure'; END IF; END$$;
CREATE EVENT TRIGGER refuse_gate_rewrite ON ddl_command_end WHEN TAG IN ('CREATE FUNCTION') EXECUTE FUNCTION refuse_gate_rewrite();''')
        failed = sql(MIGRATION.read_text(), check_rc=False)
        check(failed.returncode != 0 and 'injected_gate_failure' in failed.stderr, 'an injected failure at the third rewrite stops the migration')
        check({s: value(f"SELECT md5(pg_get_functiondef('public.{s}'::regprocedure))") for s in PRODUCTION} == PRODUCTION,
              'after the failure all three functions are their production preimage')
        check(value(metadata) == meta_before and value(snapshot) == rows_before, 'after the failure nothing else moved')
        sql('DROP EVENT TRIGGER refuse_gate_rewrite; DROP FUNCTION refuse_gate_rewrite();')

        # ---- the migration --------------------------------------------------
        sql(MIGRATION.read_text())
        after = json.loads(value(answers))
        check(after == before, f"old and new give identical answers on {len(before['marker'])} heads and {len(before['unsettled'])} events (marker, finish proof, sweep gate)")
        check(value(snapshot) == rows_before, 'no row of any table changed')
        check(value(metadata) == meta_before, 'owner, ACL, volatility, security and settings unchanged')
        new_hash = value("SELECT md5(pg_get_functiondef('fn_bounty_obligation_has_complete_marker(uuid)'::regprocedure))")
        check(new_hash != PRODUCTION['fn_bounty_obligation_has_complete_marker(uuid)'], 'the marker changed')
        for s in ('fn_tournament_has_unsettled_bounties(uuid)', 'fn_tournament_has_pending_bounty_work(uuid)'):
            check(value(f"SELECT strpos(pg_get_functiondef('{s}'::regprocedure),'{new_hash}')>0") == 't', f'{s} pins the new marker hash')
        check(value("SELECT count(*) FROM pg_proc WHERE strpos(prosrc,'11700b51aab5116d79a8dc0078242def')>0") == '0', 'no pin on the old marker is left')
        old_marker = dump_function('fn_bounty_obligation_has_complete_marker')
        check(value("SELECT prosrc FROM pg_proc WHERE oid='fn_bounty_obligation_has_complete_marker(uuid)'::regprocedure").replace(' OFFSET 0) u', ') u').replace('\n            OFFSET 0\n', '\n')
              in old_marker, 'the marker differs from production by the two OFFSET 0 clauses only')
        ratio_after = unit_calls_per_marker()
        check(ratio_after < ratio_before, f'unit helper calls per marker call fall ({ratio_before:.2f} -> {ratio_after:.2f})')
        check(value(f"SELECT fn_bounty_obligation_has_complete_marker('{uid(424242)}')") == 'f', 'a missing obligation still proves nothing')

        # ---- the compiled copies still refuse a stale source -----------------
        marker_def = value("SELECT pg_get_functiondef('fn_bounty_obligation_has_complete_marker(uuid)'::regprocedure)")
        sql(marker_def.replace('AS $function$', 'AS $function$\n-- drift', 1))
        refused = sql(f"SELECT fn_tournament_has_unsettled_bounties('{events[0]}');", check_rc=False)
        check(refused.returncode != 0 and 'scoped_bounty_marker_source_changed' in refused.stderr, 'the finish proof still refuses a drifted marker')
        fallback = json.loads(value("SELECT jsonb_object_agg(t.id, fn_tournament_has_pending_bounty_work(t.id)) FROM tournaments t"))
        check(fallback == before['pending'], 'the sweep gate falls back to the marker itself with the same answers')
        sql(marker_def)

        # ---- a replay refuses ------------------------------------------------
        replay = sql(MIGRATION.read_text(), check_rc=False)
        check(replay.returncode != 0 and 'bounty_proof_fence_preimage_changed' in replay.stderr, 'a replay refuses')
        check(json.loads(value(answers)) == before and value(snapshot) == rows_before, 'after the replay the answers and rows are unchanged')

        for role, allowed in (('service_role', 't'), ('anon', 'f'), ('authenticated', 'f')):
            for s in PRODUCTION:
                check(value(f"SELECT has_function_privilege('{role}','{s}','EXECUTE')") == allowed, f'{role} execute on {s} is {allowed}')
        result = {'status': 'passed', 'checks': len(checks), 'postgres': version.strip(),
                  'heads': len(before['marker']), 'events': len(before['unsettled']),
                  'unit_calls_per_marker': {'before': round(ratio_before, 2), 'after': round(ratio_after, 2)},
                  'passed': checks}
        if args.output:
            args.output.mkdir(parents=True, exist_ok=True)
            (args.output / 'RESULTS.json').write_text(json.dumps(result, indent=2) + '\n')
        print(json.dumps({k: v for k, v in result.items() if k != 'passed'}))
    finally:
        run('pg_ctl', '-D', str(scratch / 'data'), '-m', 'immediate', 'stop', check_rc=False)
