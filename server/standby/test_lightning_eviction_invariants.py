import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import threading
import time
import unittest

STANDBY_DIR = Path(__file__).resolve().parent
TRIALS = STANDBY_DIR / 'standby-trials.sh'
ENGINE = STANDBY_DIR / 'standby-engine.sh'
MAX_UNIX_SOCKET_PATH = 100
SOCKET_PROBE_NAME = '.s.PGSQL.54320.lock'


def _pg_env() -> dict[str, str]:
    """Deterministic C locale so Homebrew PostgreSQL 17 starts even when LC_ALL/LANG are unset."""
    return {**os.environ, 'LC_ALL': 'C', 'LANG': 'C'}


def _short_pg_socket_dir() -> Path:
    """Return a private socket directory short enough for macOS 104-byte AF_UNIX sun_path."""
    candidates: list[str] = []
    for raw in (os.environ.get('TMPDIR'), tempfile.gettempdir(), '/tmp'):
        if raw and raw not in candidates:
            candidates.append(raw)
    for base in candidates:
        probe = os.path.join(base, 'pgs-XXXXXX', SOCKET_PROBE_NAME)
        if len(probe.encode('utf-8')) <= MAX_UNIX_SOCKET_PATH and os.path.isdir(base):
            sockdir = Path(tempfile.mkdtemp(prefix='pgs-', dir=base))
            if hasattr(os, 'geteuid') and os.geteuid() == 0:
                sockdir.chmod(0o777)
            return sockdir
    raise RuntimeError('no temp directory short enough for a PostgreSQL Unix socket')


def _start_pg_or_raise_with_log(pg_bin: Path, data_dir: Path, log_file: Path, sockdir: Path, port: str) -> None:
    proc = subprocess.run(
        [
            str(pg_bin / 'pg_ctl'), '-D', str(data_dir), '-l', str(log_file),
            '-o', f"-k {sockdir} -p {port} -c listen_addresses='' -c shared_memory_type=mmap",
            '-w', 'start',
        ],
        capture_output=True, text=True, check=False, env=_pg_env(),
    )
    if proc.returncode != 0:
        log_tail = log_file.read_text(encoding='utf-8', errors='replace')[-4000:] if log_file.exists() else '(no pg.log)'
        raise RuntimeError(
            f'pg_ctl start failed (rc={proc.returncode}): {proc.stdout}\n{proc.stderr}\n--- pg.log ---\n{log_tail}'
        )


def find_pg_bin() -> Path | None:
    explicit = os.environ.get('PG_BIN')
    if explicit:
        candidate = Path(explicit)
        if (
            (candidate / 'initdb').exists()
            and (candidate / 'pg_ctl').exists()
            and (candidate / 'psql').exists()
        ):
            return candidate
        raise FileNotFoundError(
            f'PG_BIN={explicit!r} was explicitly set, but initdb/pg_ctl/psql were not found there'
        )
    for c in (
        Path('/usr/lib/postgresql/17/bin'),
        Path('/opt/homebrew/opt/postgresql@17/bin'),
        Path('/opt/homebrew/bin'),
    ):
        if (c / 'initdb').exists() and (c / 'pg_ctl').exists() and (c / 'psql').exists():
            return c
    return None


def run_trial_fn(
    call: str,
    mock_psql_output: str,
    mock_psql_exit: int = 0,
    recheck_seconds: int = 0,
) -> subprocess.CompletedProcess:
    script = f"""
set -Eeuo pipefail
export LIGHTNING_INVARIANT_RECHECK_SECONDS={recheck_seconds}
source {json.dumps(str(TRIALS))}
psql_db() {{
  cat >/dev/null || true
  printf '%s' {json.dumps(mock_psql_output)}
  return {mock_psql_exit}
}}
{call}
"""
    return subprocess.run(['bash', '-c', script], capture_output=True, text=True, check=False)


def run_trial_fn_sequence(
    outputs: list[tuple[str, int]],
    recheck_seconds: int = 1,
    mock_sleep: bool = True,
) -> tuple[subprocess.CompletedProcess, int]:
    """Run check_lightning_eviction_invariants with sequenced psql_db responses and return (proc, call_count)."""
    base = os.environ.get('TMPDIR') or tempfile.gettempdir()
    workdir = Path(tempfile.mkdtemp(prefix='sb-seq-', dir=base))
    try:
        for idx, (out, rc) in enumerate(outputs):
            (workdir / f'out_{idx}.txt').write_text(out, encoding='utf-8')
            (workdir / f'rc_{idx}.txt').write_text(str(rc), encoding='utf-8')
        counter = workdir / 'count.txt'
        counter.write_text('0', encoding='utf-8')
        sleep_override = 'sleep() { :; }' if mock_sleep else ''
        script = f"""
set -Eeuo pipefail
export LIGHTNING_INVARIANT_RECHECK_SECONDS={recheck_seconds}
source {json.dumps(str(TRIALS))}
{sleep_override}
psql_db() {{
  cat >/dev/null || true
  local n
  n=$(cat {json.dumps(str(counter))})
  echo $((n + 1)) > {json.dumps(str(counter))}
  cat {json.dumps(str(workdir))}/out_${{n}}.txt
  return $(cat {json.dumps(str(workdir))}/rc_${{n}}.txt)
}}
check_lightning_eviction_invariants
"""
        proc = subprocess.run(['bash', '-c', script], capture_output=True, text=True, check=False)
        calls = int(counter.read_text(encoding='utf-8').strip())
        return proc, calls
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


class LightningEvictionInvariantsUnitTests(unittest.TestCase):
    def test_sql_is_read_only_indexed_and_bounded(self):
        src = TRIALS.read_text(encoding='utf-8')
        start = src.index("<<'SQL_LIGHTNING_INVARIANTS'")
        end = src.index('SQL_LIGHTNING_INVARIANTS\n', start + 25)
        sql = src[start:end]
        self.assertIn('SET TRANSACTION READ ONLY;', sql)
        self.assertIn("SET LOCAL statement_timeout = '10s';", sql)
        self.assertIn("SET LOCAL lock_timeout = '2s';", sql)
        self.assertIn('ROLLBACK;', sql)
        self.assertNotIn('COMMIT;', sql)
        self.assertNotRegex(sql, r'\b(INSERT|UPDATE|DELETE|TRUNCATE|ALTER|DROP)\b')
        # Bounded indexed probes on lightning_hand.formed_at (no full-history MIN/MAX scan).
        self.assertIn("lh.formed_at >= clock_timestamp() - interval '30 minutes'", sql)
        self.assertIn("lh.formed_at >= clock_timestamp() - interval '24 hours'", sql)
        self.assertNotIn('MAX(lh.settled_at)', sql)
        self.assertNotIn('MIN(lh.settled_at)', sql)
        # Matches fn_cash_session_hands_owed (hr_engine_ack) and fn_lightning_player_in_hand (lightning_reservation).
        self.assertIn("hr_engine_ack", sql)
        self.assertIn("public.lightning_reservation", sql)
        self.assertIn("public.lightning_pool_slot", sql)
        self.assertIn("public.cash_cluster_epoch", sql)
        self.assertIn("public.seat_departure_requests", sql)
        self.assertIn("public.hand_state_snapshots", sql)
        self.assertIn('structurally_broken', sql)
        self.assertIn('stuck_leave_pending', sql)
        self.assertIn("COALESCE((to_jsonb(t)->>'lifecycle'), '') <> 'closed'", sql)

    def test_cmd_certify_invokes_check_and_embeds_verdict(self):
        src = ENGINE.read_text(encoding='utf-8')
        certify = src[src.index('cmd_certify() {'):]
        self.assertIn('lightning_invariants_check=$(check_lightning_eviction_invariants)', certify)
        self.assertIn("record 'lightning_eviction_invariants_failed'", certify)
        self.assertIn("record 'lightning_eviction_invariants_unreadable'", certify)
        self.assertIn("record 'lightning_eviction_invariants_unavailable'", certify)
        self.assertIn('{"status":"unreadable","reason":"invalid_json"}', certify)
        self.assertIn('"lightningEvictionInvariants": json.loads(sys.argv[13])', certify)

    def test_find_pg_bin_fails_closed_when_explicit_pg_bin_is_missing(self):
        prev = os.environ.get('PG_BIN')
        os.environ['PG_BIN'] = '/nonexistent/pg17/bin/path'
        try:
            with self.assertRaises(FileNotFoundError):
                find_pg_bin()
        finally:
            if prev is None:
                os.environ.pop('PG_BIN', None)
            else:
                os.environ['PG_BIN'] = prev

    def test_passes_on_zero_violations(self):
        payload = json.dumps({
            'status': 'pass',
            'strandedAnchorSeats': 0,
            'stalledBlindOffSessions': 0,
            'stuckLeavePendingSeats': 0,
            'strandedSamples': [],
            'stalledSamples': [],
            'stuckLeavePendingSamples': [],
        })
        res = run_trial_fn('check_lightning_eviction_invariants', payload)
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual(json.loads(res.stdout)['status'], 'pass')

    def test_passes_when_not_armed(self):
        payload = json.dumps({
            'status': 'not_armed',
            'strandedAnchorSeats': 0,
            'stalledBlindOffSessions': 0,
            'stuckLeavePendingSeats': 0,
            'strandedSamples': [],
            'stalledSamples': [],
            'stuckLeavePendingSamples': [],
        })
        res = run_trial_fn('check_lightning_eviction_invariants', payload)
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual(json.loads(res.stdout)['status'], 'not_armed')

    def test_fails_when_stranded_anchor_detected(self):
        payload = json.dumps({
            'status': 'fail',
            'strandedAnchorSeats': 1,
            'stalledBlindOffSessions': 0,
            'stuckLeavePendingSeats': 0,
            'strandedSamples': [{'user_id': 'u1', 'exit_reason': 'disconnect_expired'}],
            'stalledSamples': [],
            'stuckLeavePendingSamples': [],
        })
        res = run_trial_fn('check_lightning_eviction_invariants', payload)
        self.assertEqual(res.returncode, 1)
        out = json.loads(res.stdout)
        self.assertEqual(out['status'], 'fail')
        self.assertEqual(out['strandedAnchorSeats'], 1)
        self.assertIn('strandedAnchorSeats=1', res.stderr)

    def test_fails_when_stuck_leave_pending_detected(self):
        payload = json.dumps({
            'status': 'pass',  # Even if raw status lied, count > 0 must fail closed.
            'strandedAnchorSeats': 0,
            'stalledBlindOffSessions': 0,
            'stuckLeavePendingSeats': 1,
            'strandedSamples': [],
            'stalledSamples': [],
            'stuckLeavePendingSamples': [{'user_id': 'u2', 'table_id': 't1'}],
        })
        res = run_trial_fn('check_lightning_eviction_invariants', payload)
        self.assertEqual(res.returncode, 1)
        out = json.loads(res.stdout)
        self.assertEqual(out['status'], 'fail')
        self.assertEqual(out['stuckLeavePendingSeats'], 1)
        self.assertIn('stuckLeavePendingSeats=1', res.stderr)

    def test_fails_when_stalled_blind_off_detected(self):
        payload = json.dumps({
            'status': 'pass',  # Even if raw status lied, count > 0 must fail closed.
            'strandedAnchorSeats': 0,
            'stalledBlindOffSessions': 2,
            'stuckLeavePendingSeats': 0,
            'strandedSamples': [],
            'stalledSamples': [{'session_id': 's1', 'player_id': 'p1', 'hands_owed': 7, 'structurally_broken': True}],
            'stuckLeavePendingSamples': [],
        })
        res = run_trial_fn('check_lightning_eviction_invariants', payload)
        self.assertEqual(res.returncode, 1)
        out = json.loads(res.stdout)
        self.assertEqual(out['status'], 'fail')
        self.assertEqual(out['stalledBlindOffSessions'], 2)

    def test_structurally_broken_blind_off_fails_immediately_without_recheck(self):
        payload = json.dumps({
            'status': 'fail',
            'strandedAnchorSeats': 0,
            'stalledBlindOffSessions': 1,
            'stuckLeavePendingSeats': 0,
            'strandedSamples': [],
            'stalledSamples': [{
                'session_id': 's-broken',
                'player_id': 'p1',
                'hands_owed': 5,
                'hr_hands_played': 2,
                'hr_big_win_played': 0,
                'structurally_broken': True,
            }],
            'stuckLeavePendingSamples': [],
        })
        # Even with a 60s recheck window and real sleep, structurally broken skips recheck -> 1 call, instant fail.
        proc, calls = run_trial_fn_sequence([(payload, 0)], recheck_seconds=60, mock_sleep=False)
        self.assertEqual(proc.returncode, 1)
        self.assertEqual(calls, 1)
        self.assertEqual(json.loads(proc.stdout)['stalledBlindOffSessions'], 1)

    def test_healthy_blind_off_progressing_during_recheck_passes(self):
        pass1 = json.dumps({
            'status': 'fail',
            'strandedAnchorSeats': 0,
            'stalledBlindOffSessions': 1,
            'stuckLeavePendingSeats': 0,
            'strandedSamples': [],
            'stalledSamples': [{
                'session_id': 's-fresh',
                'player_id': 'p1',
                'hands_owed': 7,
                'hr_hands_played': 3,
                'hr_big_win_played': 0,
                'structurally_broken': False,
            }],
            'stuckLeavePendingSamples': [],
        })
        # Case A: hr_hands_played advanced 3 -> 4 during the recheck window.
        pass2_advanced = json.dumps({
            'status': 'fail',
            'strandedAnchorSeats': 0,
            'stalledBlindOffSessions': 1,
            'stuckLeavePendingSeats': 0,
            'strandedSamples': [],
            'stalledSamples': [{
                'session_id': 's-fresh',
                'player_id': 'p1',
                'hands_owed': 6,
                'hr_hands_played': 4,
                'hr_big_win_played': 0,
                'structurally_broken': False,
            }],
            'stuckLeavePendingSamples': [],
        })
        proc, calls = run_trial_fn_sequence([(pass1, 0), (pass2_advanced, 0)], recheck_seconds=8)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(calls, 2)
        out = json.loads(proc.stdout)
        self.assertEqual(out['status'], 'pass')
        self.assertEqual(out['stalledBlindOffSessions'], 0)

        # Case B: player entered a hand or settled one -> no longer in pass 2 stalled list.
        pass2_clear = json.dumps({
            'status': 'pass',
            'strandedAnchorSeats': 0,
            'stalledBlindOffSessions': 0,
            'stuckLeavePendingSeats': 0,
            'strandedSamples': [],
            'stalledSamples': [],
            'stuckLeavePendingSamples': [],
        })
        proc2, calls2 = run_trial_fn_sequence([(pass1, 0), (pass2_clear, 0)], recheck_seconds=8)
        self.assertEqual(proc2.returncode, 0, proc2.stderr)
        self.assertEqual(calls2, 2)
        self.assertEqual(json.loads(proc2.stdout)['status'], 'pass')

    def test_healthy_blind_off_unchanged_across_recheck_fails(self):
        stalled = json.dumps({
            'status': 'fail',
            'strandedAnchorSeats': 0,
            'stalledBlindOffSessions': 1,
            'stuckLeavePendingSeats': 0,
            'strandedSamples': [],
            'stalledSamples': [{
                'session_id': 's-stuck',
                'player_id': 'p1',
                'hands_owed': 7,
                'hr_hands_played': 3,
                'hr_big_win_played': 0,
                'structurally_broken': False,
            }],
            'stuckLeavePendingSamples': [],
        })
        proc, calls = run_trial_fn_sequence([(stalled, 0), (stalled, 0)], recheck_seconds=8)
        self.assertEqual(proc.returncode, 1)
        self.assertEqual(calls, 2)
        out = json.loads(proc.stdout)
        self.assertEqual(out['status'], 'fail')
        self.assertEqual(out['stalledBlindOffSessions'], 1)

    def test_fails_closed_on_psql_error_or_malformed_json(self):
        res_err = run_trial_fn('check_lightning_eviction_invariants', '', mock_psql_exit=2)
        self.assertEqual(res_err.returncode, 2)
        self.assertEqual(json.loads(res_err.stdout)['status'], 'unreadable')

        res_bad = run_trial_fn('check_lightning_eviction_invariants', 'not-json')
        self.assertEqual(res_bad.returncode, 2)
        self.assertEqual(json.loads(res_bad.stdout)['status'], 'unreadable')


class LightningEvictionInvariantsPg17Tests(unittest.TestCase):
    def test_cmd_seed_settles_copied_lightning_games_before_the_copy_is_valid(self):
        src = ENGINE.read_text(encoding='utf-8')
        seed = src[src.index('\ncmd_seed() {'):]
        settled = seed.index('settled_lightning=$(settle_copied_lightning_games)')
        self.assertLess(seed.index("standby cash cluster parent missing"), settled)
        self.assertLess(settled, seed.index("data['restoreValidated'] = True"))

    def test_cmd_seed_observes_copied_cash_tables_before_the_copy_is_valid(self):
        src = ENGINE.read_text(encoding='utf-8')
        seed = src[src.index('\ncmd_seed() {'):]
        observed = seed.index('observed_tables=$(observe_copied_cash_tables)')
        self.assertLess(seed.index("standby cash cluster parent missing"), observed)
        self.assertLess(observed, seed.index("data['restoreValidated'] = True"))

    def test_a_copied_lightning_game_without_its_pool_is_settled_and_not_stranded(self):
        """2026-12-18 run 50398928236: sixteen seats of a game copied in Lightning read as stranded."""
        pg_bin = find_pg_bin()
        if pg_bin is None:
            self.skipTest('PostgreSQL 17 binaries not present')
        src = ENGINE.read_text(encoding='utf-8')
        fn = src[src.index('settle_copied_lightning_games() {'):]
        fn = fn[:fn.index('\n}\n') + 3]
        observe = src[src.index('observe_copied_cash_tables() {'):]
        fn += observe[:observe.index('\n}\n') + 3]
        base = os.environ.get('TMPDIR') or tempfile.gettempdir()
        workdir = Path(tempfile.mkdtemp(prefix='sb-st-', dir=base))
        sockdir = _short_pg_socket_dir()
        pg_env = _pg_env()
        port = '5432'
        user = os.environ.get('USER') or 'postgres'
        started = False
        try:
            subprocess.run(
                [str(pg_bin / 'initdb'), '-D', str(workdir / 'data'), '-A', 'trust', '--no-locale', '-U', user],
                check=True, capture_output=True, text=True, env=pg_env,
            )
            _start_pg_or_raise_with_log(pg_bin, workdir / 'data', workdir / 'pg.log', sockdir, port)
            started = True
            psql = [str(pg_bin / 'psql'), '-h', str(sockdir), '-p', port, '-U', user, '-d', 'postgres', '-v', 'ON_ERROR_STOP=1']

            def shell(call: str) -> subprocess.CompletedProcess:
                script = f"""
set -Eeuo pipefail
export LIGHTNING_INVARIANT_RECHECK_SECONDS=0
source {json.dumps(str(TRIALS))}
{fn}
psql_db() {{
  {json.dumps(str(pg_bin / 'psql'))} -h {json.dumps(str(sockdir))} -p {json.dumps(port)} -U {json.dumps(user)} -d postgres -v ON_ERROR_STOP=1 "$@"
}}
{call}
"""
                return subprocess.run(['bash', '-c', script], capture_output=True, text=True, check=False, env=pg_env)

            def rows(sql: str) -> list[str]:
                out = subprocess.run([*psql, '-XqAt', '-c', sql], check=True, capture_output=True, text=True, env=pg_env).stdout
                return out.split()

            # A copy whose schema predates Lightning settles nothing.
            bare = shell('settle_copied_lightning_games')
            self.assertEqual((bare.returncode, bare.stdout.strip()), (0, '0'), bare.stderr)

            unobserved = shell('observe_copied_cash_tables')
            self.assertEqual((unobserved.returncode, unobserved.stdout.strip()), (0, '0'), unobserved.stderr)

            # Games: 1 copied in Lightning without its pool; 2 in Lightning with
            # an open pool session; 3 already must_move, halted by an operator.
            subprocess.run(psql, input="""
CREATE TABLE public.cash_games (id uuid PRIMARY KEY, cluster_mode text, lightning_enabled boolean, cluster_epoch integer);
CREATE TABLE public.cash_cluster_epoch (cluster_id uuid, epoch integer, mode text, started_by text,
  started_at timestamptz DEFAULT clock_timestamp(), ended_at timestamptz, PRIMARY KEY (cluster_id, epoch));
CREATE TABLE public.tables (id uuid PRIMARY KEY, cluster_id uuid, tournament_id uuid, status text DEFAULT 'running',
  lifecycle text DEFAULT 'live', is_deleted boolean DEFAULT false, dealing_halted_at timestamptz,
  dealing_halted_reason text, dealing_halt_observed_at timestamptz);
CREATE TABLE public.table_seats (id uuid PRIMARY KEY, table_id uuid, user_id uuid, seat_number integer, stack numeric,
  joined_at timestamptz, left_at timestamptz, is_sitting_out boolean DEFAULT false, leave_pending boolean DEFAULT false);
CREATE TABLE public.cash_player_session (id uuid PRIMARY KEY, player_id uuid, table_id uuid, baseline numeric,
  opened_at timestamptz, closed_at timestamptz, hr_hands_required integer, hr_hands_played integer,
  hr_completed boolean, hr_blind_off boolean, hr_engine_ack boolean, hr_started_at timestamptz);
CREATE TABLE public.lightning_pool_session (id uuid PRIMARY KEY, cluster_id uuid, player_id uuid, anchor_seat_id uuid,
  entered_at timestamptz, exited_at timestamptz, exit_reason text);
CREATE TABLE public.lightning_instance (id uuid PRIMARY KEY, cluster_id uuid, hand_id uuid, state text);
CREATE TABLE public.lightning_hand (hand_id uuid PRIMARY KEY, cluster_id uuid, cluster_epoch integer, formed_at timestamptz, settled_at timestamptz);
CREATE TABLE public.lightning_hand_player (hand_id uuid, player_id uuid, PRIMARY KEY (hand_id, player_id));
CREATE FUNCTION public.epoch_follows() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN
  UPDATE public.cash_cluster_epoch SET ended_at = clock_timestamp() WHERE cluster_id = NEW.id AND ended_at IS NULL;
  INSERT INTO public.cash_cluster_epoch (cluster_id, epoch, mode, started_by)
  VALUES (NEW.id, NEW.cluster_epoch, NEW.cluster_mode, current_setting('ca.epoch_reason', true));
  RETURN NULL; END $f$;
INSERT INTO public.cash_games SELECT ('70000000-0000-4000-8000-00000000000' || n)::uuid,
  CASE n WHEN 3 THEN 'must_move' ELSE 'lightning' END, true, 69 FROM generate_series(1, 3) n;
INSERT INTO public.cash_cluster_epoch SELECT id, cluster_epoch, cluster_mode, 'lightning_on', clock_timestamp() - interval '30 minutes' FROM public.cash_games;
INSERT INTO public.tables (id, cluster_id, dealing_halted_at, dealing_halted_reason)
  SELECT ('30000000-0000-4000-8000-00000000000' || n)::uuid, ('70000000-0000-4000-8000-00000000000' || n)::uuid,
         now(), CASE n WHEN 3 THEN 'operator' ELSE 'lightning' END FROM generate_series(1, 3) n;
INSERT INTO public.table_seats (id, table_id, user_id, seat_number, stack, joined_at)
  SELECT ('40000000-0000-4000-8000-00000000000' || n)::uuid, ('30000000-0000-4000-8000-00000000000' || n)::uuid,
         ('10000000-0000-4000-8000-00000000000' || n)::uuid, 1, 400, now() - interval '30 minutes' FROM generate_series(1, 3) n;
INSERT INTO public.lightning_pool_session VALUES ('60000000-0000-4000-8000-000000000002', '70000000-0000-4000-8000-000000000002',
  '10000000-0000-4000-8000-000000000002', '40000000-0000-4000-8000-000000000002', now() - interval '20 minutes');
CREATE TRIGGER epoch_follows AFTER UPDATE OF cluster_epoch, cluster_mode ON public.cash_games FOR EACH ROW EXECUTE FUNCTION public.epoch_follows();
""", check=True, capture_output=True, text=True)

            # Tables 1 and 2 arrived unobserved; 3 already has its own record; a
            # tournament table is not a cash table. Columns, operations and the
            # projected keys are production's (read 2026-12-18).
            subprocess.run(psql, input="""
CREATE TABLE public.union_pnl_inventory_events (event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_name text NOT NULL, row_id uuid NOT NULL, observed_at timestamptz NOT NULL, transaction_id xid8 NOT NULL,
  operation text NOT NULL CHECK (operation IN ('baseline', 'INSERT', 'UPDATE', 'DELETE')), before_row jsonb, after_row jsonb,
  CHECK ((operation IN ('baseline', 'INSERT') AND before_row IS NULL AND after_row IS NOT NULL)
      OR (operation = 'UPDATE' AND before_row IS NOT NULL AND after_row IS NOT NULL)
      OR (operation = 'DELETE' AND before_row IS NOT NULL AND after_row IS NULL)));
CREATE FUNCTION public.fn_union_pnl_original_frame(OUT transaction_id xid8, OUT observed_at timestamptz)
  LANGUAGE sql VOLATILE AS $f$ SELECT pg_current_xact_id(), clock_timestamp() $f$;
CREATE FUNCTION public.fn_union_pnl_inventory_project(p_source text, p_row jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE
  AS $f$ SELECT jsonb_build_object('id', p_row->'id', 'tournament_id', p_row->'tournament_id') $f$;
INSERT INTO public.tables (id, tournament_id) VALUES ('30000000-0000-4000-8000-000000000008', '90000000-0000-4000-8000-000000000001');
INSERT INTO public.union_pnl_inventory_events (source_name, row_id, observed_at, transaction_id, operation, after_row)
  VALUES ('tables', '30000000-0000-4000-8000-000000000003', now() - interval '1 day', pg_current_xact_id(), 'INSERT', '{}');
""", check=True, capture_output=True, text=True)
            observed = shell('observe_copied_cash_tables')
            self.assertEqual((observed.returncode, observed.stdout.strip()), (0, '2'), observed.stderr)
            self.assertEqual(
                rows("SELECT right(row_id::text, 1), operation, right(after_row->>'id', 1) FROM public.union_pnl_inventory_events ORDER BY row_id"),
                ['1|baseline|1', '2|baseline|2', '3|INSERT|'],
            )
            self.assertEqual(shell('observe_copied_cash_tables').stdout.strip(), '0')
            subprocess.run([*psql, '-c', "DELETE FROM public.tables WHERE tournament_id IS NOT NULL"],
                           check=True, capture_output=True, text=True)

            before = shell('check_lightning_eviction_invariants')
            self.assertEqual(before.returncode, 1, before.stderr)
            stranded = json.loads(before.stdout)
            self.assertEqual(stranded['strandedAnchorSeats'], 1)
            self.assertEqual(stranded['strandedSamples'][0]['exit_reason'], 'never_entered')

            seats = "SELECT md5(string_agg(to_jsonb(s)::text, '|' ORDER BY id)) FROM public.table_seats s"
            seats_before = rows(seats)
            settled = shell('settle_copied_lightning_games')
            self.assertEqual((settled.returncode, settled.stdout.strip()), (0, '1'), settled.stderr)
            self.assertEqual(rows(seats), seats_before)
            self.assertEqual(
                rows('SELECT cluster_mode, cluster_epoch FROM public.cash_games ORDER BY id'),
                ['must_move|70', 'lightning|69', 'must_move|69'],
            )
            self.assertEqual(
                rows("SELECT coalesce(dealing_halted_reason, 'dealing') FROM public.tables ORDER BY id"),
                ['dealing', 'lightning', 'operator'],
            )
            self.assertEqual(
                rows("SELECT mode, started_by FROM public.cash_cluster_epoch WHERE epoch = 70 AND ended_at IS NULL"),
                ['must_move|standby_copy_has_no_pool'],
            )
            after = shell('check_lightning_eviction_invariants')
            self.assertEqual(after.returncode, 0, after.stderr)
            self.assertEqual(json.loads(after.stdout)['strandedAnchorSeats'], 0)

            # Settling twice changes nothing more, and a seat really stranded in
            # a game that has a pool is still caught.
            self.assertEqual(shell('settle_copied_lightning_games').stdout.strip(), '0')
            subprocess.run(psql, input="""
INSERT INTO public.table_seats (id, table_id, user_id, seat_number, stack, joined_at) VALUES
 ('40000000-0000-4000-8000-000000000009', '30000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000009', 2, 400, now() - interval '30 minutes');
""", check=True, capture_output=True, text=True)
            self.assertEqual(shell('settle_copied_lightning_games').stdout.strip(), '0')
            real = shell('check_lightning_eviction_invariants')
            self.assertEqual(real.returncode, 1)
            self.assertEqual(json.loads(real.stdout)['strandedAnchorSeats'], 1)
        finally:
            if started:
                subprocess.run(
                    [str(pg_bin / 'pg_ctl'), '-D', str(workdir / 'data'), '-m', 'immediate', '-w', 'stop'],
                    capture_output=True, text=True, check=False, env=pg_env,
                )
            shutil.rmtree(sockdir, ignore_errors=True)
            shutil.rmtree(workdir, ignore_errors=True)

    def test_real_sql_against_throwaway_postgres_17(self):
        pg_bin = find_pg_bin()
        if pg_bin is None:
            self.skipTest('PostgreSQL 17 binaries not present')

        base = os.environ.get('TMPDIR') or tempfile.gettempdir()
        workdir = Path(tempfile.mkdtemp(prefix='sb-lg-', dir=base))
        sockdir = _short_pg_socket_dir()
        pg_env = _pg_env()
        port = '5432'
        user = os.environ.get('USER') or 'postgres'
        started = False
        try:
            subprocess.run(
                [str(pg_bin / 'initdb'), '-D', str(workdir / 'data'), '-A', 'trust', '--no-locale', '-U', user],
                check=True, capture_output=True, text=True, env=pg_env,
            )
            _start_pg_or_raise_with_log(pg_bin, workdir / 'data', workdir / 'pg.log', sockdir, port)
            started = True
            psql_base = [str(pg_bin / 'psql'), '-h', str(sockdir), '-p', port, '-U', user, '-d', 'postgres', '-v', 'ON_ERROR_STOP=1']

            def run_check(recheck_seconds: int = 0) -> subprocess.CompletedProcess:
                script = f"""
set -Eeuo pipefail
export LIGHTNING_INVARIANT_RECHECK_SECONDS={recheck_seconds}
source {json.dumps(str(TRIALS))}
psql_db() {{
  {json.dumps(str(pg_bin / 'psql'))} -h {json.dumps(str(sockdir))} -p {json.dumps(port)} -U {json.dumps(user)} -d postgres -v ON_ERROR_STOP=1 "$@"
}}
check_lightning_eviction_invariants
"""
                return subprocess.run(['bash', '-c', script], capture_output=True, text=True, check=False, env=pg_env)

            # 1. Empty database without Lightning tables -> not_armed (exit 0).
            r0 = run_check()
            self.assertEqual(r0.returncode, 0, r0.stderr)
            self.assertEqual(json.loads(r0.stdout)['status'], 'not_armed')

            # 2. Install production-shape Lightning tables + indexes and verify clean pass.
            schema_sql = """
CREATE TABLE public.cash_games (id uuid PRIMARY KEY, cluster_mode text, lightning_enabled boolean, cluster_epoch integer DEFAULT 1);
CREATE TABLE public.cash_cluster_epoch (
  cluster_id uuid NOT NULL, epoch integer NOT NULL, mode text NOT NULL,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(), ended_at timestamptz,
  PRIMARY KEY (cluster_id, epoch)
);
CREATE TABLE public.tables (
  id uuid PRIMARY KEY, cluster_id uuid, tournament_id uuid DEFAULT NULL,
  status text DEFAULT 'active', lifecycle text DEFAULT 'live', is_deleted boolean DEFAULT false
);
CREATE TABLE public.table_seats (
  id uuid PRIMARY KEY, occupancy_id uuid DEFAULT gen_random_uuid(), table_id uuid, user_id uuid, seat_number integer,
  stack numeric, joined_at timestamptz, left_at timestamptz, is_sitting_out boolean DEFAULT false,
  leave_pending boolean DEFAULT false
);
CREATE TABLE public.seat_departure_requests (
  occupancy_id uuid PRIMARY KEY, user_id uuid NOT NULL, table_id uuid NOT NULL,
  seat_number integer NOT NULL, leave_mode text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.hand_state_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), table_id uuid NOT NULL, is_complete boolean NOT NULL DEFAULT false
);
CREATE TABLE public.cash_player_session (
  id uuid PRIMARY KEY, player_id uuid, table_id uuid, baseline numeric,
  opened_at timestamptz, closed_at timestamptz,
  hr_hands_required integer DEFAULT 0, hr_hands_played integer DEFAULT 0,
  hr_completed boolean DEFAULT false, hr_blind_off boolean DEFAULT false,
  hr_engine_ack boolean DEFAULT false, hr_started_at timestamptz,
  hr_big_win_required integer DEFAULT 0, hr_big_win_played integer DEFAULT 0,
  hr_big_win_at timestamptz, stay_last_tick_at timestamptz
);
CREATE TABLE public.lightning_pool_session (
  id uuid PRIMARY KEY, cluster_id uuid, player_id uuid, anchor_seat_id uuid,
  cash_player_session_id uuid, entered_at timestamptz, exited_at timestamptz,
  exit_reason text, updated_at timestamptz
);
CREATE TABLE public.lightning_pool_slot (
  id uuid PRIMARY KEY, cluster_id uuid, player_id uuid, pool_session_id uuid, closed_at timestamptz
);
CREATE TABLE public.lightning_instance (id uuid PRIMARY KEY, cluster_id uuid, hand_id uuid, state text);
CREATE TABLE public.lightning_reservation (
  id uuid PRIMARY KEY, cluster_id uuid, player_id uuid, lightning_instance_id uuid,
  state text, expires_at timestamptz
);
CREATE TABLE public.lightning_hand (
  hand_id uuid PRIMARY KEY, cluster_id uuid, cluster_epoch integer DEFAULT 1,
  formed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  settled_at timestamptz
);
CREATE INDEX lightning_hand_by_formed_at ON public.lightning_hand (formed_at, cluster_id);
CREATE TABLE public.lightning_hand_player (
  hand_id uuid NOT NULL, player_id uuid NOT NULL,
  PRIMARY KEY (hand_id, player_id)
);

INSERT INTO public.cash_games VALUES ('70000000-0000-4000-8000-000000000001', 'lightning', true, 1);
INSERT INTO public.cash_cluster_epoch VALUES ('70000000-0000-4000-8000-000000000001', 1, 'lightning', clock_timestamp() - interval '30 minutes', NULL);
INSERT INTO public.tables VALUES ('30000000-0000-4000-8000-000000000001', '70000000-0000-4000-8000-000000000001', NULL, 'active', 'live', false);
INSERT INTO public.lightning_hand VALUES
  ('80000000-0000-4000-8000-000000000001', '70000000-0000-4000-8000-000000000001', 1, clock_timestamp() - interval '21 minutes', clock_timestamp() - interval '20 minutes'),
  ('80000000-0000-4000-8000-000000000002', '70000000-0000-4000-8000-000000000001', 1, clock_timestamp() - interval '2 minutes', clock_timestamp() - interval '1 minute');
"""
            subprocess.run(psql_base, input=schema_sql, check=True, capture_output=True, text=True)
            r1 = run_check()
            self.assertEqual(r1.returncode, 0, r1.stderr)
            self.assertEqual(json.loads(r1.stdout)['status'], 'pass')

            # 3. Unacknowledged obligation (hr_engine_ack = false) MUST NOT false-positive.
            unacked_sql = """
INSERT INTO public.table_seats (id, table_id, user_id, seat_number, stack, joined_at, left_at, is_sitting_out) VALUES
  ('40000000-0000-4000-8000-000000000009', '30000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000009', 9, 90.00, clock_timestamp() - interval '30 minutes', NULL, false);
INSERT INTO public.cash_player_session (id, player_id, table_id, baseline, opened_at, closed_at, hr_hands_required, hr_hands_played, hr_completed, hr_blind_off, hr_engine_ack, hr_started_at, hr_big_win_required, hr_big_win_played) VALUES
  ('50000000-0000-4000-8000-000000000009', '10000000-0000-4000-8000-000000000009', '30000000-0000-4000-8000-000000000001', 50.00, clock_timestamp() - interval '30 minutes', NULL, 10, 0, false, true, false, clock_timestamp() - interval '25 minutes', 0, 0);
INSERT INTO public.lightning_pool_session VALUES
  ('60000000-0000-4000-8000-000000000009', '70000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000009', '40000000-0000-4000-8000-000000000009', '50000000-0000-4000-8000-000000000009', clock_timestamp() - interval '25 minutes', NULL, NULL, clock_timestamp() - interval '20 minutes');
INSERT INTO public.lightning_pool_slot VALUES
  ('61000000-0000-4000-8000-000000000009', '70000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000009', '60000000-0000-4000-8000-000000000009', NULL);
"""
            subprocess.run(psql_base, input=unacked_sql, check=True, capture_output=True, text=True)
            r_unacked = run_check()
            self.assertEqual(r_unacked.returncode, 0, r_unacked.stderr)
            self.assertEqual(json.loads(r_unacked.stdout)['stalledBlindOffSessions'], 0)

            # 4. Seed 1 stranded anchor seat + 1 structurally broken blind-off (missing open pool slot, even though hr_started_at is 1m ago).
            # Verify it fails IMMEDIATELY without waiting for a 60s recheck window!
            seed_broken = """
INSERT INTO public.table_seats (id, table_id, user_id, seat_number, stack, joined_at, left_at, is_sitting_out) VALUES
  ('40000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 1, 75.00, clock_timestamp() - interval '30 minutes', NULL, false),
  ('40000000-0000-4000-8000-000000000002', '30000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002', 2, 90.00, clock_timestamp() - interval '30 minutes', NULL, false);
INSERT INTO public.cash_player_session (id, player_id, table_id, baseline, opened_at, closed_at, hr_hands_required, hr_hands_played, hr_completed, hr_blind_off, hr_engine_ack, hr_started_at, hr_big_win_required, hr_big_win_played) VALUES
  ('50000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000001', 50.00, clock_timestamp() - interval '30 minutes', NULL, 0, 0, false, false, false, NULL, 0, 0),
  ('50000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000002', '30000000-0000-4000-8000-000000000001', 50.00, clock_timestamp() - interval '30 minutes', NULL, 10, 3, false, true, true, clock_timestamp() - interval '1 minute', 0, 0);
INSERT INTO public.lightning_pool_session VALUES
  ('60000000-0000-4000-8000-000000000001', '70000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000001', clock_timestamp() - interval '25 minutes', clock_timestamp() - interval '10 minutes', 'disconnect_expired', clock_timestamp() - interval '10 minutes'),
  ('60000000-0000-4000-8000-000000000002', '70000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002', '40000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000002', clock_timestamp() - interval '25 minutes', NULL, NULL, clock_timestamp() - interval '20 minutes');
"""
            subprocess.run(psql_base, input=seed_broken, check=True, capture_output=True, text=True)
            t0 = time.monotonic()
            r2 = run_check(recheck_seconds=60)
            elapsed = time.monotonic() - t0
            self.assertLess(elapsed, 10.0, 'structurally broken blind-off should fail immediately without sleeping')
            self.assertEqual(r2.returncode, 1)
            out2 = json.loads(r2.stdout)
            self.assertEqual(out2['status'], 'fail')
            self.assertEqual(out2['strandedAnchorSeats'], 1)
            self.assertEqual(out2['stalledBlindOffSessions'], 1)
            self.assertEqual(out2['stuckLeavePendingSeats'], 0)
            self.assertTrue(out2['stalledSamples'][0]['structurally_broken'])

            # 5. Give player 1 a pending reservation (forming window) and fix player 2 into a
            # structurally healthy blind-off whose hr_started_at is 25m old; advance hr_hands_played
            # during a 2s recheck window -> BOTH clear cleanly (0 violations)!
            prepare_recheck_sql = """
INSERT INTO public.lightning_reservation VALUES
  ('91000000-0000-4000-8000-000000000001', '70000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', NULL, 'pending', clock_timestamp() + interval '30 seconds');
INSERT INTO public.lightning_pool_slot VALUES
  ('61000000-0000-4000-8000-000000000002', '70000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002', '60000000-0000-4000-8000-000000000002', NULL);
UPDATE public.cash_player_session
   SET hr_started_at = clock_timestamp() - interval '25 minutes'
 WHERE id = '50000000-0000-4000-8000-000000000002';
"""
            subprocess.run(psql_base, input=prepare_recheck_sql, check=True, capture_output=True, text=True)

            def advance_progress():
                time.sleep(0.5)
                subprocess.run(
                    psql_base,
                    input="UPDATE public.cash_player_session SET hr_hands_played = 4 WHERE id = '50000000-0000-4000-8000-000000000002';",
                    check=True, capture_output=True, text=True,
                )

            worker = threading.Thread(target=advance_progress)
            worker.start()
            try:
                r3 = run_check(recheck_seconds=2)
            finally:
                worker.join()
            self.assertEqual(r3.returncode, 0, r3.stderr)
            out3 = json.loads(r3.stdout)
            self.assertEqual(out3['status'], 'pass')
            self.assertEqual(out3['strandedAnchorSeats'], 0)
            self.assertEqual(out3['stalledBlindOffSessions'], 0)
            self.assertEqual(out3['stuckLeavePendingSeats'], 0)

            # 6. Fresh stay_last_tick_at (< 15m) prevents false-flagging an otherwise old blind-off session.
            fresh_tick_sql = """
UPDATE public.cash_player_session
   SET stay_last_tick_at = clock_timestamp() - interval '2 minutes'
 WHERE id = '50000000-0000-4000-8000-000000000002';
"""
            subprocess.run(psql_base, input=fresh_tick_sql, check=True, capture_output=True, text=True)
            r_tick = run_check(recheck_seconds=0)
            self.assertEqual(r_tick.returncode, 0, r_tick.stderr)
            self.assertEqual(json.loads(r_tick.stdout)['stalledBlindOffSessions'], 0)

            # 7. Never-entered stranded anchor seat (no lightning_pool_session row at all):
            #    - Clamped to cash_cluster_epoch.started_at: fresh epoch (< 5m) -> 0 stranded.
            #    - Once epoch is > 5m old -> caught with exit_reason='never_entered'.
            #    - Setting leave_pending=true excludes it from stranded (tracked by stuck_leave_pending).
            never_entered_sql = """
INSERT INTO public.cash_games VALUES ('70000000-0000-4000-8000-000000000002', 'lightning', true, 2);
INSERT INTO public.cash_cluster_epoch VALUES ('70000000-0000-4000-8000-000000000002', 2, 'lightning', clock_timestamp() - interval '1 minute', NULL);
INSERT INTO public.tables VALUES ('30000000-0000-4000-8000-000000000002', '70000000-0000-4000-8000-000000000002', NULL, 'active', 'live', false);
INSERT INTO public.table_seats (id, occupancy_id, table_id, user_id, seat_number, stack, joined_at, left_at, is_sitting_out, leave_pending) VALUES
  ('40000000-0000-4000-8000-000000000003', '41000000-0000-4000-8000-000000000003', '30000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000003', 3, 100.00, clock_timestamp() - interval '30 minutes', NULL, false, false);
"""
            subprocess.run(psql_base, input=never_entered_sql, check=True, capture_output=True, text=True)
            r_fresh_epoch = run_check(recheck_seconds=0)
            self.assertEqual(r_fresh_epoch.returncode, 0, r_fresh_epoch.stderr)
            self.assertEqual(json.loads(r_fresh_epoch.stdout)['strandedAnchorSeats'], 0)

            subprocess.run(
                psql_base,
                input="UPDATE public.cash_cluster_epoch SET started_at = clock_timestamp() - interval '10 minutes' WHERE cluster_id = '70000000-0000-4000-8000-000000000002' AND epoch = 2;",
                check=True, capture_output=True, text=True,
            )
            r_never = run_check(recheck_seconds=0)
            self.assertEqual(r_never.returncode, 1)
            out_never = json.loads(r_never.stdout)
            self.assertEqual(out_never['strandedAnchorSeats'], 1)
            self.assertEqual(out_never['strandedSamples'][0]['exit_reason'], 'never_entered')

            # 8. Structurally broken blind-off on a cluster with ZERO lightning_hand rows MUST STILL FAIL!
            zero_hand_broken_sql = """
UPDATE public.table_seats SET leave_pending = true WHERE id = '40000000-0000-4000-8000-000000000003';
INSERT INTO public.seat_departure_requests VALUES
  ('41000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000003', '30000000-0000-4000-8000-000000000002', 3, 'voluntary', clock_timestamp() - interval '1 minute');
INSERT INTO public.table_seats (id, occupancy_id, table_id, user_id, seat_number, stack, joined_at, left_at, is_sitting_out, leave_pending) VALUES
  ('40000000-0000-4000-8000-000000000004', '41000000-0000-4000-8000-000000000004', '30000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000004', 4, 80.00, clock_timestamp() - interval '2 minutes', NULL, true, false);
INSERT INTO public.cash_player_session (id, player_id, table_id, baseline, opened_at, closed_at, hr_hands_required, hr_hands_played, hr_completed, hr_blind_off, hr_engine_ack, hr_started_at) VALUES
  ('50000000-0000-4000-8000-000000000004', '10000000-0000-4000-8000-000000000004', '30000000-0000-4000-8000-000000000002', 50.00, clock_timestamp() - interval '2 minutes', NULL, 10, 1, false, true, true, clock_timestamp() - interval '1 minute');
"""
            subprocess.run(psql_base, input=zero_hand_broken_sql, check=True, capture_output=True, text=True)
            r_zero_hand = run_check(recheck_seconds=0)
            self.assertEqual(r_zero_hand.returncode, 1)
            out_zh = json.loads(r_zero_hand.stdout)
            # Seat 3 has leave_pending=true + fresh sdr (1m) -> excluded from stranded AND not stuck!
            self.assertEqual(out_zh['strandedAnchorSeats'], 0)
            self.assertEqual(out_zh['stuckLeavePendingSeats'], 0)
            # Seat 4 is structurally broken (sitting out & no pool session) on cluster 2 which has 0 lightning_hand rows -> caught!
            self.assertEqual(out_zh['stalledBlindOffSessions'], 1)
            self.assertTrue(out_zh['stalledSamples'][0]['structurally_broken'])

            # 9. stuck_leave_pending catches > 5m old sdr.created_at, respects incomplete hand_state_snapshots,
            #    and ignores tables with lifecycle='closed'!
            stuck_lp_sql = """
UPDATE public.cash_player_session SET closed_at = clock_timestamp() WHERE id = '50000000-0000-4000-8000-000000000004';
UPDATE public.seat_departure_requests SET created_at = clock_timestamp() - interval '10 minutes' WHERE occupancy_id = '41000000-0000-4000-8000-000000000003';
"""
            subprocess.run(psql_base, input=stuck_lp_sql, check=True, capture_output=True, text=True)
            r_stuck = run_check(recheck_seconds=0)
            self.assertEqual(r_stuck.returncode, 1)
            out_stuck = json.loads(r_stuck.stdout)
            self.assertEqual(out_stuck['stuckLeavePendingSeats'], 1)
            self.assertEqual(out_stuck['stuckLeavePendingSamples'][0]['user_id'], '10000000-0000-4000-8000-000000000003')

            # Incomplete hand_state_snapshot on that table suppresses stuck_leave_pending (hand still finishing).
            subprocess.run(
                psql_base,
                input="INSERT INTO public.hand_state_snapshots (table_id, is_complete) VALUES ('30000000-0000-4000-8000-000000000002', false);",
                check=True, capture_output=True, text=True,
            )
            r_hss = run_check(recheck_seconds=0)
            self.assertEqual(r_hss.returncode, 0, r_hss.stderr)
            self.assertEqual(json.loads(r_hss.stdout)['stuckLeavePendingSeats'], 0)

            # Complete the snapshot, re-open broken blind-off + stranded seat on table 2, then mark table 2 lifecycle='closed'
            # (while keeping status='active' & is_deleted=false) -> ALL three CTEs must ignore lifecycle='closed'!
            closed_lifecycle_sql = """
UPDATE public.hand_state_snapshots SET is_complete = true WHERE table_id = '30000000-0000-4000-8000-000000000002';
UPDATE public.cash_player_session SET closed_at = NULL WHERE id = '50000000-0000-4000-8000-000000000004';
INSERT INTO public.table_seats (id, occupancy_id, table_id, user_id, seat_number, stack, joined_at, left_at, is_sitting_out, leave_pending) VALUES
  ('40000000-0000-4000-8000-000000000005', '41000000-0000-4000-8000-000000000005', '30000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000005', 5, 60.00, clock_timestamp() - interval '30 minutes', NULL, false, false);
UPDATE public.tables SET lifecycle = 'closed' WHERE id = '30000000-0000-4000-8000-000000000002';
"""
            subprocess.run(psql_base, input=closed_lifecycle_sql, check=True, capture_output=True, text=True)
            r_closed = run_check(recheck_seconds=0)
            self.assertEqual(r_closed.returncode, 0, r_closed.stderr)
            out_closed = json.loads(r_closed.stdout)
            self.assertEqual(out_closed['status'], 'pass')
            self.assertEqual(out_closed['strandedAnchorSeats'], 0)
            self.assertEqual(out_closed['stalledBlindOffSessions'], 0)
            self.assertEqual(out_closed['stuckLeavePendingSeats'], 0)

            # 10. Classic Cash / Must Move voluntary leave_pending held by active Hit-and-Run
            #     blind-off (progress < 10m) MUST NOT false-positive stuck_leave_pending, whereas:
            #     - stalled blind-off (progress > 10m) MUST FAIL;
            #     - asked-before-HR exempt seat (sdr.created_at <= hr_started_at) MUST FAIL;
            #     - forced leave_mode MUST FAIL;
            #     - active Lightning cluster seat MUST FAIL even with hr_blind_off=true.
            classic_active_blindoff_sql = """
INSERT INTO public.cash_games VALUES ('70000000-0000-4000-8000-000000000010', 'must_move', false, 0);
INSERT INTO public.tables VALUES ('30000000-0000-4000-8000-000000000010', '70000000-0000-4000-8000-000000000010', NULL, 'active', 'live', false);
INSERT INTO public.table_seats (id, occupancy_id, table_id, user_id, seat_number, stack, joined_at, left_at, is_sitting_out, leave_pending) VALUES
  ('40000000-0000-4000-8000-000000000010', '41000000-0000-4000-8000-000000000010', '30000000-0000-4000-8000-000000000010', '10000000-0000-4000-8000-000000000010', 6, 85.00, clock_timestamp() - interval '25 minutes', NULL, true, true);
INSERT INTO public.seat_departure_requests VALUES
  ('41000000-0000-4000-8000-000000000010', '10000000-0000-4000-8000-000000000010', '30000000-0000-4000-8000-000000000010', 6, 'voluntary', clock_timestamp() - interval '8 minutes');
INSERT INTO public.cash_player_session (id, player_id, table_id, baseline, opened_at, closed_at, hr_hands_required, hr_hands_played, hr_completed, hr_blind_off, hr_engine_ack, hr_started_at, stay_last_tick_at) VALUES
  ('50000000-0000-4000-8000-000000000010', '10000000-0000-4000-8000-000000000010', '30000000-0000-4000-8000-000000000010', 50.00, clock_timestamp() - interval '25 minutes', NULL, 20, 9, false, true, true, clock_timestamp() - interval '15 minutes', clock_timestamp() - interval '2 minutes');
"""
            subprocess.run(psql_base, input=classic_active_blindoff_sql, check=True, capture_output=True, text=True)
            r_classic_ok = run_check(recheck_seconds=0)
            self.assertEqual(r_classic_ok.returncode, 0, r_classic_ok.stderr)
            self.assertEqual(json.loads(r_classic_ok.stdout)['stuckLeavePendingSeats'], 0)

            # 10b. Stall progress > 10m (e.g. Wave B's p.leave_pending !== true deadlock) -> MUST FAIL!
            subprocess.run(
                psql_base,
                input="UPDATE public.cash_player_session SET stay_last_tick_at = clock_timestamp() - interval '12 minutes' WHERE id = '50000000-0000-4000-8000-000000000010';",
                check=True, capture_output=True, text=True,
            )
            r_classic_stalled = run_check(recheck_seconds=0)
            self.assertEqual(r_classic_stalled.returncode, 1)
            self.assertEqual(json.loads(r_classic_stalled.stdout)['stuckLeavePendingSeats'], 1)

            # 10c. Restore fresh progress, but sdr.created_at <= hr_started_at (asked before HR started -> exempt!) -> MUST FAIL!
            subprocess.run(
                psql_base,
                input="UPDATE public.cash_player_session SET stay_last_tick_at = clock_timestamp() - interval '1 minute', hr_started_at = clock_timestamp() - interval '7 minutes' WHERE id = '50000000-0000-4000-8000-000000000010';",
                check=True, capture_output=True, text=True,
            )
            r_asked_before = run_check(recheck_seconds=0)
            self.assertEqual(r_asked_before.returncode, 1)
            self.assertEqual(json.loads(r_asked_before.stdout)['stuckLeavePendingSeats'], 1)

            # 10d. Restore hr_started_at before sdr, but switch leave_mode='forced' -> MUST FAIL!
            subprocess.run(
                psql_base,
                input="""
UPDATE public.cash_player_session SET hr_started_at = clock_timestamp() - interval '15 minutes' WHERE id = '50000000-0000-4000-8000-000000000010';
UPDATE public.seat_departure_requests SET leave_mode = 'forced' WHERE occupancy_id = '41000000-0000-4000-8000-000000000010';
""",
                check=True, capture_output=True, text=True,
            )
            r_forced = run_check(recheck_seconds=0)
            self.assertEqual(r_forced.returncode, 1)
            self.assertEqual(json.loads(r_forced.stdout)['stuckLeavePendingSeats'], 1)

            # 10e. Restore voluntary, but turn cluster into active Lightning -> MUST FAIL (Lightning must clear leave_pending)!
            subprocess.run(
                psql_base,
                input="""
UPDATE public.seat_departure_requests SET leave_mode = 'voluntary' WHERE occupancy_id = '41000000-0000-4000-8000-000000000010';
UPDATE public.cash_games SET cluster_mode = 'lightning', lightning_enabled = true WHERE id = '70000000-0000-4000-8000-000000000010';
""",
                check=True, capture_output=True, text=True,
            )
            r_lightning_lp = run_check(recheck_seconds=0)
            self.assertEqual(r_lightning_lp.returncode, 1)
            self.assertEqual(json.loads(r_lightning_lp.stdout)['stuckLeavePendingSeats'], 1)

            # 10f. Back to must_move, delete seat_departure_requests row (NULL sdr join!) ->
            #      three-valued SQL logic must NOT drop the row; MUST FAIL!
            subprocess.run(
                psql_base,
                input="""
UPDATE public.cash_games SET cluster_mode = 'must_move', lightning_enabled = false WHERE id = '70000000-0000-4000-8000-000000000010';
DELETE FROM public.seat_departure_requests WHERE occupancy_id = '41000000-0000-4000-8000-000000000010';
""",
                check=True, capture_output=True, text=True,
            )
            r_missing_sdr = run_check(recheck_seconds=0)
            self.assertEqual(r_missing_sdr.returncode, 1)
            self.assertEqual(json.loads(r_missing_sdr.stdout)['stuckLeavePendingSeats'], 1)

            # 11. Unsettled Lightning pools (2026-12-19 hardening after #13728):
            #     Close the 10f stuck seat first so only the settlement invariant is under test.
            subprocess.run(
                psql_base,
                input="""
UPDATE public.table_seats SET left_at = clock_timestamp() WHERE occupancy_id = '41000000-0000-4000-8000-000000000010';
-- 11a: 6 aged hands, 0 settled (pre-#13728 0-of-206 blackout) -> MUST FAIL!
INSERT INTO public.lightning_hand (hand_id, cluster_id, cluster_epoch, formed_at, settled_at)
SELECT gen_random_uuid(), '70000000-0000-4000-8000-000000000020', 1, clock_timestamp() - interval '10 minutes', NULL
FROM generate_series(1, 6);
""",
                check=True, capture_output=True, text=True,
            )
            r_blackout = run_check(recheck_seconds=0)
            self.assertEqual(r_blackout.returncode, 1, r_blackout.stderr)
            out_blackout = json.loads(r_blackout.stdout)
            self.assertEqual(out_blackout['status'], 'fail')
            self.assertEqual(out_blackout['unsettledLightningPools'], 1)
            self.assertEqual(out_blackout['unsettledLightningSamples'][0]['formed_aged'], 6)
            self.assertEqual(out_blackout['unsettledLightningSamples'][0]['settled_aged'], 0)
            self.assertIn('unsettledLightningPools=1', r_blackout.stderr)

            # 11b: Settle all 6 hands -> MUST PASS!
            subprocess.run(
                psql_base,
                input="UPDATE public.lightning_hand SET settled_at = formed_at + interval '30 seconds' WHERE cluster_id = '70000000-0000-4000-8000-000000000020';",
                check=True, capture_output=True, text=True,
            )
            r_settled = run_check(recheck_seconds=0)
            self.assertEqual(r_settled.returncode, 0, r_settled.stderr)
            self.assertEqual(json.loads(r_settled.stdout)['unsettledLightningPools'], 0)

            # 11c: 10 aged hands with only 4 settled (>50% unsettled) -> MUST FAIL!
            subprocess.run(
                psql_base,
                input="""
INSERT INTO public.lightning_hand (hand_id, cluster_id, cluster_epoch, formed_at, settled_at)
SELECT gen_random_uuid(), '70000000-0000-4000-8000-000000000021', 1,
       clock_timestamp() - interval '10 minutes',
       CASE WHEN g <= 4 THEN clock_timestamp() - interval '9 minutes' ELSE NULL END
FROM generate_series(1, 10) g;
""",
                check=True, capture_output=True, text=True,
            )
            r_majority_fail = run_check(recheck_seconds=0)
            self.assertEqual(r_majority_fail.returncode, 1, r_majority_fail.stderr)
            self.assertEqual(json.loads(r_majority_fail.stdout)['unsettledLightningPools'], 1)

            # 11d: Settle 2 more (6/10 settled) + add 5 fresh in-flight hands (<1m old, settled_at NULL) -> MUST PASS!
            subprocess.run(
                psql_base,
                input="""
UPDATE public.lightning_hand SET settled_at = formed_at + interval '30 seconds'
WHERE hand_id IN (
  SELECT hand_id FROM public.lightning_hand
  WHERE cluster_id = '70000000-0000-4000-8000-000000000021' AND settled_at IS NULL
  LIMIT 2
);
INSERT INTO public.lightning_hand (hand_id, cluster_id, cluster_epoch, formed_at, settled_at)
SELECT gen_random_uuid(), '70000000-0000-4000-8000-000000000021', 1, clock_timestamp() - interval '30 seconds', NULL
FROM generate_series(1, 5);
""",
                check=True, capture_output=True, text=True,
            )
            r_inflight_ok = run_check(recheck_seconds=0)
            self.assertEqual(r_inflight_ok.returncode, 0, r_inflight_ok.stderr)
            self.assertEqual(json.loads(r_inflight_ok.stdout)['unsettledLightningPools'], 0)
        finally:
            if started:
                subprocess.run(
                    [str(pg_bin / 'pg_ctl'), '-D', str(workdir / 'data'), '-m', 'immediate', '-w', 'stop'],
                    capture_output=True, text=True, check=False, env=pg_env,
                )
            shutil.rmtree(sockdir, ignore_errors=True)
            shutil.rmtree(workdir, ignore_errors=True)


if __name__ == '__main__':
    unittest.main()
