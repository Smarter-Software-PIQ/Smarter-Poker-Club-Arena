#!/usr/bin/env python3
"""THE SOAK TOURNAMENT'S DOORS ARE PROVED ON PRODUCTION'S OWN SCHEMA (2026-12-31).

The observe-only soak tournament (server/standby/standby-trials.sh,
soak_tournament_start and soak_tournament_observe) creates its event through
fn_create_tournament and enters its field through
fn_register_horse_for_tournament, on the Backup's copy of production's schema.
The Backup harness itself cannot run anywhere else: it needs Docker, the
standby database stack and an engine image. So a door that changes its terms
would only show on the single Backup host, as an observation that says
not_started.

This runs the REAL bash functions with psql_db pointed at a local PostgreSQL
that holds production's schema-only capture (the artifact
window-rehearsal-schema, restored by the cancel-chain harness this file
reuses), and proves the database half:

  day        the event is created and sixty horses enter through the doors;
             each paid one chip; the terms are the ones the comment promises
             (six-handed, no rebuy, no synchronized break, five-minute levels,
             blinds above every stack from the second level); the one-use
             sign-in is gone
  night      outside 06:00 to 23:00 Chicago the door refuses, nothing is
             created and the answer names the refusal
  again      a fixture that never started is cancelled by the next run and
             every entry refunded
  playing    while an earlier fixture is still playing, the next run adds none
  watched    the observation reads tables dealt, table moves, the longest wait
             outside a declared break and the longest unrecorded knockout from
             hands, knockout candidates and the roster (rows written by this
             test, triggers off), and the engine log's two lines
  unstarted  an event the engine never started is cancelled at the end of the
             soak and every entry refunded
  refused    when the entry door refuses every horse the event is cancelled

NOT proved here, and only a real Backup run can: that the candidate engine
starts, seats, deals, balances and finishes the event.

EXIT 0 passed, 1 failed, 3 could not tell (no capture, no PostgreSQL 17).
"""
import argparse
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ENGINE = ROOT / 'server/standby/standby-engine.sh'
TRIALS = ROOT / 'server/standby/standby-trials.sh'
CLUB = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'
OWNER = 'a0000000-0000-0000-0000-0000000000f0'
NAME = 'Backup Soak Observation'

spec = importlib.util.spec_from_file_location('cancel_chain', ROOT / 'scripts/ci/test-cancel-chain-on-production-schema.py')
cancel_chain = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cancel_chain)


def zone_where_it_is(hour: int) -> str:
    """A fixed-offset zone in which the wall clock reads `hour` now (POSIX names: the sign is inverted)."""
    offset = ((hour - datetime.now(timezone.utc).hour + 11) % 24) - 11
    return 'Etc/GMT' if offset == 0 else f"Etc/GMT{'-' if offset > 0 else '+'}{abs(offset)}"


HORSES = """
SET session_replication_role = replica;
INSERT INTO auth.users (id, email)
  SELECT ('c0000000-0000-0000-0000-' || lpad(i::text, 12, '0'))::uuid, 'h' || i || '@players.example' FROM generate_series(1, {n}) i;
INSERT INTO public.profiles (id, username, display_name, is_horse)
  SELECT ('c0000000-0000-0000-0000-' || lpad(i::text, 12, '0'))::uuid, 'soakhorse' || i, 'Soak Horse ' || i, true FROM generate_series(1, {n}) i;
INSERT INTO public.club_members (club_id, user_id, role, status, chip_balance, joined_at)
  SELECT '{club}', ('c0000000-0000-0000-0000-' || lpad(i::text, 12, '0'))::uuid, 'player', 'active', 500, now() - interval '2 days'
    FROM generate_series(1, {n}) i;
UPDATE smarter_private.daily_window_policy SET time_zone = '{zone}';
SET session_replication_role = origin;
"""


class Room:
    """One copy of the restored schema with the cancel-chain base rows and `horses` free horses."""

    def __init__(self, pg, name: str, horses: int, hour: int):
        self.pg, self.db = pg, name
        pg.psql('postgres', f'DROP DATABASE IF EXISTS {name}')
        pg.psql('postgres', f'CREATE DATABASE {name} TEMPLATE prod_template')
        cancel_chain.load_reference(pg, name)
        pg.psql(name, HORSES.format(n=horses, club=CLUB, zone=zone_where_it_is(hour)))

    def sql(self, text: str) -> str:
        return self.pg.psql(self.db, text).stdout.strip()

    def run(self, call: str, engine_log: str = '') -> dict:
        """The real bash function, psql_db pointed at this room, docker answering only `logs`."""
        log = Path(self.pg.work) / 'engine.log'
        log.write_text(engine_log)
        script = f'''
set -Eeuo pipefail
source {json.dumps(str(ENGINE))}
source {json.dumps(str(TRIALS))}
psql_db() {{ {json.dumps(str(self.pg.bin / "psql"))} -h {json.dumps(str(self.pg.work))} -p {self.pg.port} -U postgres -d {self.db} -X -v ON_ERROR_STOP=1 "$@"; }}
timeout() {{ shift; "$@"; }}
docker() {{ if [ "$1" = logs ]; then cat {json.dumps(str(log))}; else return 9; fi; }}
CONTAINER=club-arena-engine-standby
{call}
'''
        done = subprocess.run(['bash', '-c', script], capture_output=True, text=True, timeout=300)
        assert done.returncode == 0, f'{call} returned {done.returncode}: it must always return 0\n{done.stderr[-2000:]}'
        lines = [line for line in done.stdout.splitlines() if line.strip()]
        assert len(lines) == 1, f'{call} must print exactly one line, printed {len(lines)}:\n{done.stdout[-2000:]}'
        return json.loads(lines[0])


def wrong_wallets(room, tid: str) -> str:
    """Horses whose wallet is not what they began with (1,000 in the base room, 500 here) less one chip per live entry in `tid`."""
    return room.sql(f"""
      SELECT count(*) FROM public.club_members m JOIN public.profiles p ON p.id = m.user_id AND p.is_horse IS TRUE
       WHERE m.club_id = '{CLUB}'
         AND m.chip_balance <> (CASE WHEN m.user_id::text LIKE 'c0000000%' THEN 500 ELSE 1000 END)
           - (SELECT count(*) FROM public.tournament_players tp
               WHERE tp.tournament_id = '{tid}' AND tp.user_id = m.user_id AND tp.status = 'registered')""")


def check(condition, message):
    if not condition:
        raise AssertionError(message)


def prove(pg) -> None:
    started_at = time.time()

    # ── night: the door refuses and nothing is left ─────────────────────────
    night = Room(pg, 'soak_night', 90, hour=2)
    answer = night.run('soak_tournament_start')
    check(answer['status'] == 'not_started' and answer['reason'] == 'create_refused', f'night: {answer}')
    check(answer['answer'] == {'error': 'tournament_start_outside_daily_hours', 'success': False}, f'night: {answer}')
    check(night.sql('SELECT count(*) FROM public.tournaments') == '0', 'night: an event was created')
    check(night.sql(f"SELECT count(*) FROM auth.sessions WHERE user_id = '{OWNER}'") == '1', 'night: the one-use sign-in was left behind')

    # ── day: created and entered through the doors ──────────────────────────
    day = Room(pg, 'soak_day', 90, hour=12)
    sessions_before = day.sql('SELECT count(*) FROM auth.sessions')
    first = day.run('soak_tournament_start')
    check(first['status'] == 'started', f'day: {first}')
    check(first['entered'] == 60 and first['wanted'] == 60 and first['tables'] == 10 and first['tableSize'] == 6, f'day: {first}')
    check(first['clubId'] == CLUB and first['createdBy'] == OWNER and first['refusedEntries'] == {}, f'day: {first}')
    check(first['freeHorses'] == 92, f'day: the base room holds two horses and this test ninety: {first}')
    check(140 <= first['startsAtEpoch'] - time.time() <= 151, f"day: starts {first['startsAtEpoch'] - time.time():.0f}s ahead")
    tid = first['tournamentId']
    terms = json.loads(day.sql(f"""
      SELECT jsonb_build_object('status', status, 'type', tournament_type, 'contract', format_contract, 'name', name,
        'buy', buy_in_amount, 'fee', buy_in_fee, 'stack', starting_chips, 'table', table_size, 'min', min_players,
        'rebuy', is_rebuy, 'reentry', is_reentry, 'addon', add_on_available, 'sync', synchronized_breaks,
        'late', late_reg_levels, 'free', free_buy, 'guarantee', guaranteed_prize, 'current', current_players,
        'levels', blind_structure::jsonb, 'started', started_at)
        FROM public.tournaments WHERE id = '{tid}'"""))
    check(terms['status'] == 'REGISTERING' and terms['type'] == 'MTT' and terms['name'] == NAME, f'terms: {terms}')
    check(terms['buy'] + terms['fee'] == 1 and terms['stack'] == 1000 and terms['table'] == 6 and terms['min'] == 3, f'terms: {terms}')
    check(terms['rebuy'] is False and terms['reentry'] is False and terms['addon'] is False, f'a rebuy would knock nobody out: {terms}')
    check(terms['sync'] is False and terms['late'] == 0 and terms['free'] is False and terms['guarantee'] == 0, f'terms: {terms}')
    check(terms['current'] == 60 and terms['started'] is None, f'terms: {terms}')
    levels = terms['levels']
    check([level['durationMinutes'] for level in levels] == [5, 5, 5, 5], f'levels: {levels}')
    check(levels[0]['bigBlind'] * 20 == terms['stack'], f'the first level is twenty big blinds: {levels[0]}')
    check(all(level['bigBlind'] > terms['stack'] for level in levels[1:]), f'from the second level every hand is all-in: {levels}')
    check(day.sql(f"SELECT count(*) FROM public.tournament_players WHERE tournament_id = '{tid}' AND status = 'registered'") == '60', 'day: sixty registered')
    check(day.sql(f"""SELECT count(*) FROM public.tournament_players tp JOIN public.profiles p ON p.id = tp.user_id
                       WHERE tp.tournament_id = '{tid}' AND p.is_horse IS NOT TRUE""") == '0', 'day: only horses enter')
    check(wrong_wallets(day, tid) == '0', 'day: each entrant paid one chip through the door and nobody else paid')
    check(day.sql('SELECT count(*) FROM auth.sessions') == sessions_before, 'day: the one-use sign-in was left behind')

    # ── again: the unstarted fixture is cancelled and refunded, a new one made ──
    second = day.run('soak_tournament_start')
    check(second['status'] == 'started' and second['neverStartedFixturesCancelled'] == 1 and second['tournamentId'] != tid, f'again: {second}')
    check(day.sql(f"SELECT status FROM public.tournaments WHERE id = '{tid}'") == 'CANCELLED', 'again: the first was not cancelled')
    check(wrong_wallets(day, second['tournamentId']) == '0', 'again: a refund or an entry went missing')
    tid = second['tournamentId']

    # ── playing: rows this test writes (triggers off) stand in for the engine ──
    def user(i):
        return f'c0000000-0000-0000-0000-{i:012d}'
    entrants = day.sql(f"SELECT string_agg(user_id::text, ',' ORDER BY user_id) FROM public.tournament_players WHERE tournament_id = '{tid}'").split(',')
    a, b, c, d = entrants[:4]
    soak_from = int(time.time()) - 900
    soak_until = soak_from + 900
    def at(seconds):
        return f"to_timestamp({soak_from + seconds})"
    def hand(table, start, end, players):
        doc = json.dumps([{'userId': p} for p in players])
        return (f"INSERT INTO public.hand_history (id, table_id, tournament_id, started_at, ended_at, created_at, players) VALUES "
                f"(gen_random_uuid(), '{table}', '{tid}', {at(start)}, {at(end)}, {at(end)}, '{doc}'::jsonb);")
    t1, t2 = 'd0000000-0000-0000-0000-000000000001', 'd0000000-0000-0000-0000-000000000002'
    other = 'e0000000-0000-0000-0000-000000000001'
    day.sql(f"""
      SET session_replication_role = replica;
      UPDATE public.tournaments SET status = 'RUNNING', started_at = {at(100)}, current_level = 2 WHERE id = '{tid}';
      INSERT INTO public.tables (id, name, tournament_id, game_type) VALUES ('{t1}', 'Soak 1', '{tid}', 'tournament'), ('{t2}', 'Soak 2', '{tid}', 'tournament');
      {hand(t1, 100, 130, [a, b])}
      {hand(t1, 135, 160, [a, b])}
      {hand(t2, 100, 140, [c, d])}
      -- Table 2 breaks: c moves to table 1 and waits 60 s for cards, 20 s of it hand-for-hand.
      {hand(t1, 200, 230, [a, b, c])}
      -- b is knocked out in the hand ending at 230: recorded on the roster 9 s later, the candidate resolved 12 s later.
      UPDATE public.tournament_players SET status = 'eliminated', eliminated_at = {at(239)} WHERE tournament_id = '{tid}' AND user_id = '{b}';
      INSERT INTO public.tournament_knockout_candidates (tournament_id, eliminated_user_id, table_id, seat_id, seat_joined_at, hand_id, hand_number, stack_before, stack_after, state, created_at, resolved_at)
        VALUES ('{tid}', '{b}', '{t1}', gen_random_uuid(), {at(90)}, gen_random_uuid(), 1000001, 400, 0, 'eliminated', {at(230)}, {at(242)}),
               -- d busted at 140 and is still not recorded at the end of the soak.
               ('{tid}', '{d}', '{t2}', gen_random_uuid(), {at(90)}, gen_random_uuid(), 1000002, 300, 0, 'pending', {at(140)}, NULL);
      INSERT INTO public.ca_tournament_hand_for_hand (tournament_id, started_at, ended_at) VALUES ('{tid}', {at(150)}, {at(170)});
      -- A hand of another event, and one of this event after the soak ended: neither is this soak's.
      INSERT INTO public.hand_history (id, table_id, tournament_id, started_at, ended_at, created_at, players)
        VALUES (gen_random_uuid(), '{other}', '{other}', {at(300)}, {at(320)}, {at(320)}, '[]'::jsonb);
      {hand(t1, 910, 930, [a, c])}
      SET session_replication_role = origin;
    """)
    third = day.run('soak_tournament_start')
    check(third['status'] == 'not_started' and third['reason'] == 'previous_fixture_unfinished', f'playing: {third}')
    check(third['previous'][0]['tournamentId'] == tid and third['previous'][0]['status'] == 'RUNNING', f'playing: {third}')
    check(day.sql(f"SELECT count(*) FROM public.tournaments WHERE name = '{NAME}'") == '2', 'playing: a second event was added beside a playing one')

    # ── watched ─────────────────────────────────────────────────────────────
    log = '\n'.join([
        f'[EventDbBulkhead] tournament {tid} is congested (slow); bound lowered: bound=8 inFlight=8',
        f'[EventDbBulkhead] tournament {tid} is congested (slow); bound lowered: bound=6 inFlight=6',
        f'[EventDbBulkhead] tournament {other} is congested (slow); bound lowered: bound=6',
        f'[GameServer.stalled_elimination_successor_drain_requested] Error: Tournament {tid} bust stage stalled',
        f'[GameServer.stuck_tournament_successor_drain_requested] Error: Tournament {other} table x had no running dealer',
        f'[TournamentManager] {tid} level 2',
    ]) + '\n'
    seen = day.run(f"soak_tournament_observe {json.dumps(json.dumps(second))!s} {soak_from} {soak_until}", engine_log=log)
    check(seen['schema'] == 'club-arena-soak-tournament-observation/v1' and seen['observeOnly'] is True and seen['status'] == 'observed', f'watched: {seen}')
    check(seen['fixture'] == second, 'watched: the fixture answer is carried whole')
    check(seen['engineLog'] == {'boundLoweredLines': 2, 'watchdogHandoffLines': 1}, f"watched: {seen['engineLog']}")
    check(seen['neverStartedCleanup'] == 'not_needed', f'watched: {seen}')
    check(seen['event']['status'] == 'RUNNING' and seen['event']['level'] == 2 and seen['event']['finishedInsideWindow'] is False, f"watched: {seen['event']}")
    check(seen['tables'] == {'created': 2, 'dealt': 2, 'stillSeatedNow': 0}, f"watched: {seen['tables']}")
    check(seen['hands']['dealt'] == 4 and seen['hands']['otherTournamentHandsInWindow'] == 1, f"watched: {seen['hands']}")
    check(seen['players'] == {'entered': 60, 'eliminated': 1, 'dealtAHand': 4, 'playedAtMoreThanOneTable': 1}, f"watched: {seen['players']}")
    # d was dealt once (ended at 140) and never again: 760 s to the end of the
    # soak, 20 s of it inside the declared hand-for-hand.
    gap = seen['longestUndealtGap']
    check(gap['userId'] == d and gap['wholeGapMs'] == 760000 and gap['outsideBreakMs'] == 740000, f'watched: {gap}')
    check(seen['knockouts'] == {'candidates': 2, 'recorded': 1, 'unrecordedAtEnd': 1, 'longestUnrecordedMs': 760000,
                                'longestLastHandToRosterMs': 9000}, f"watched: {seen['knockouts']}")
    # A window nobody could have: unreadable, said, and still one line and exit 0.
    bad = day.run(f"soak_tournament_observe {json.dumps(json.dumps(second))!s} {soak_until} {soak_from}")
    check(bad == {'status': 'unreadable', 'reason': 'no_fixture_or_window'}, f'watched: {bad}')

    # ── unstarted: the engine never started it; the end of the soak cancels it ──
    idle = Room(pg, 'soak_idle', 20, hour=12)
    made = idle.run('STANDBY_SOAK_TOURNAMENT_TABLES=3; SOAK_TOURNAMENT_TABLES=3; soak_tournament_start')
    check(made['status'] == 'started' and made['entered'] == 18 and made['wanted'] == 18, f'unstarted: {made}')
    now = int(time.time())
    left = idle.run(f"soak_tournament_observe {json.dumps(json.dumps(made))!s} {now - 60} {now + 840}")
    check(left['status'] == 'observed' and left['neverStartedCleanup'] == 'cancelled', f'unstarted: {left}')
    check(left['event']['status'] == 'REGISTERING' and left['hands']['dealt'] == 0 and left['tables']['dealt'] == 0, f'unstarted: {left}')
    check(left['engineLog'] == {'boundLoweredLines': 0, 'watchdogHandoffLines': 0}, f"unstarted: {left['engineLog']}")
    check(idle.sql(f"SELECT status FROM public.tournaments WHERE id = '{made['tournamentId']}'") == 'CANCELLED', 'unstarted: not cancelled')
    check(wrong_wallets(idle, made['tournamentId']) == '0', 'unstarted: an entry was not refunded')

    # ── refused: the entry door refuses every horse; the event is cancelled ──
    idle.sql("SET session_replication_role = replica; UPDATE public.ca_emergency_stops SET stopped = true WHERE path = 'tournament_registration'")
    none = idle.run('SOAK_TOURNAMENT_TABLES=3; soak_tournament_start')
    check(none['status'] == 'not_started' and none['reason'] == 'too_few_horses_entered' and none['entered'] == 0, f'refused: {none}')
    check(none['cancellation'] == 'cancelled' and sum(none['refusedEntries'].values()) >= 18, f'refused: {none}')
    check(idle.sql(f"SELECT status FROM public.tournaments WHERE id = '{none['tournamentId']}'") == 'CANCELLED', 'refused: not cancelled')

    # ── too few free horses: no event is created at all ─────────────────────
    few = Room(pg, 'soak_few', 3, hour=12)
    short = few.run('soak_tournament_start')
    check(short['status'] == 'not_started' and short['reason'] == 'no_house_board_with_free_horses' and short['freeHorses'] == 5, f'few: {short}')
    check(few.sql('SELECT count(*) FROM public.tournaments') == '0', 'few: an event was created')

    print(f'PASSED: the soak tournament enters, refuses, cleans up and is read on production\'s schema ({time.time() - started_at:.0f}s)')


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--dump', type=Path, required=True, help='production schema.dump (window-rehearsal-schema)')
    parser.add_argument('--pg-bin', type=Path, default=Path('/usr/lib/postgresql/17/bin'))
    parser.add_argument('--port', type=int, default=55491)
    args = parser.parse_args()
    if not args.dump.is_file():
        print(f'COULD NOT TELL: {args.dump} is not a readable schema archive', file=sys.stderr)
        return 3
    if not (args.pg_bin / 'pg_restore').exists():
        print(f'COULD NOT TELL: no PostgreSQL at {args.pg_bin}', file=sys.stderr)
        return 3
    # A short socket path (macOS limits it to 104 bytes) and the C locale's
    # own messages; never the caller's cluster.
    os.environ.setdefault('LC_ALL', 'en_US.UTF-8')
    pg = cancel_chain.Pg(args.pg_bin, args.port, Path(tempfile.gettempdir()) / f'soak-tournament-{args.port}')
    try:
        try:
            pg.start()
            cancel_chain.restore(pg, args.dump, args.pg_bin)
        except (cancel_chain.CouldNotTell, RuntimeError) as error:
            print(f'COULD NOT TELL: {error}', file=sys.stderr)
            return 3
        missing = pg.psql('prod_template', """
          SELECT string_agg(d, ', ') FROM unnest(ARRAY['public.fn_create_tournament(uuid,jsonb)',
            'public.fn_register_horse_for_tournament(uuid,uuid)', 'public.atomic_cancel_tournament(uuid,uuid)',
            'public.fn_can_create_games(uuid,uuid)', 'public.fn_ca_house_board_allows_automation(uuid)']) d
           WHERE to_regprocedure(d) IS NULL""").stdout.strip()
        if missing:
            print(f'COULD NOT TELL: the capture lacks {missing}', file=sys.stderr)
            return 3
        try:
            prove(pg)
        except AssertionError as error:
            print(f'FAILED: {error}', file=sys.stderr)
            return 1
        return 0
    finally:
        pg.stop()
        shutil.rmtree(pg.work, ignore_errors=True)


if __name__ == '__main__':
    sys.exit(main())
