#!/usr/bin/env python3
"""Native PostgreSQL proof: a hand start sent again is answered from the first one (2026-12-26).

fn_f06_begin_and_retain_hand takes the permit, saves sequence 0 and saves sequence 1 in one transaction. The engine
sends the same bytes again when the answer is lost. This plays that on production's own three bodies (their md5 are
checked), first with the door as it was, then with migration 20261227013457:

  * the fault is real: the repeat is refused 55000, and the table's next hand is refused hand_permit_unresolved;
  * after the migration the repeat, and three copies at once, get the first one's receipt, and one hand is saved;
  * a different hand 1, a hand that has moved on and a hand whose seats changed are refused as before;
  * a hand that was never saved starts as before, with or without sequence 1.

The world is the one of test-f06-retained-prepared-cancel-postgres.py; lease authority is a stand-in there and here.
Usage: PG_BIN=/usr/lib/postgresql/17/bin python3 scripts/ci/test-a-lost-hand-start-is-recognised.py
"""
import hashlib
import importlib.util
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('world', ROOT / 'scripts/ci/test-f06-retained-prepared-cancel-postgres.py')
w = importlib.util.module_from_spec(spec)
spec.loader.exec_module(w)
MIGRATIONS = ROOT / 'supabase/migrations'
MIGRATION = next(MIGRATIONS.glob('20261227013457_*.sql'))
# Where each body production runs today comes from, and the md5 of its prosrc there (read December 26).
BODIES = {
    'fn_f06_begin_hand': ('20261031161513', '0573153906216c877284fca16dcd8793'),
    'fn_f06_retain_hand_continuation': ('20261223151500', 'e37ba37f0cc77455fba0f87665a4d36c'),
    'fn_f06_begin_and_retain_hand': ('20261223151500', 'da2b9631c4c436a2436838c49d017910'),
}


def body(fn, version):
    text = next(MIGRATIONS.glob(version + '_*.sql')).read_text()
    found = re.findall(r'CREATE OR REPLACE FUNCTION public\.' + fn + r'\(.*?AS (\$\w*\$).*?\1;?', text, re.S)
    match = re.search(r'CREATE OR REPLACE FUNCTION public\.' + fn + r'\((?:.*?)AS (\$\w*\$)(?:.*?)\1', text, re.S)
    assert match and len(found) == 1, f'{fn}: {len(found)} definitions in {version}'
    return match.group(0) + ';'


def check(name, ok, detail=''):
    print(('PASS ' if ok else 'FAIL ') + name + ('' if ok else f'  [{detail}]'))
    if not ok:
        raise SystemExit(1)


def start(n, hand, events=(), seq1=True):
    zero, one = w.payload(n, hand), w.payload(n, hand, 1, list(events), True)
    sha = lambda p: hashlib.sha256(p.encode()).hexdigest()
    last = f"{w.lit(one)},'{sha(one)}'" if seq1 else 'NULL,NULL'
    return (f"SELECT public.fn_f06_begin_and_retain_hand('{w.T}','{w.G}','{w.TB}',7,'{w.permit(n)}',{hand},'{w.CUS}',"
            f"{w.lit(zero)},'{sha(zero)}',{last});")


c = w.Cluster()
try:
    c.sql(w.SCHEMA)
    c.sql(w.BODIES.read_text())
    c.sql("""CREATE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE TABLE public.ca_diamond_arena_owner_closure(club_id uuid, closed boolean); ALTER TABLE public.tables ADD club_id uuid;
CREATE TABLE smarter_private.f06_absent_permit_releases(permit_id uuid);
CREATE TABLE smarter_private.f06_operations(source_table_id uuid, state text);
CREATE TABLE smarter_private.tournament_abort_targets(tournament_id uuid, operation_id uuid);
CREATE TABLE smarter_private.tournament_abort_recoveries(tournament_id uuid, operation_id uuid);""")
    for fn, (version, md5) in BODIES.items():
        c.sql(body(fn, version))
        got = c.sql(f"SELECT md5(prosrc) FROM pg_proc WHERE proname='{fn}'").stdout.strip()
        check(f'{fn} is the body production runs', got == md5, got)
    one = lambda q: c.sql(q).stdout.strip()
    ask = lambda q: json.loads(one(q))
    saved = "SELECT count(*)||'|'||coalesce(min(hand_number),0)||'|'||coalesce(min(sequence),0) FROM smarter_private.hand_continuations"
    settle = ("DELETE FROM smarter_private.hand_continuations; ALTER TABLE smarter_private.f06_hand_permits DISABLE TRIGGER USER; "
              "UPDATE smarter_private.f06_hand_permits SET state='accepted', evidence_id=permit_id;")

    first = ask(start(1, 100))
    check('a hand starts', first['ok'] and one(saved) == '1|100|1')
    again = c.sql(start(1, 100), ok=False)
    check('before: the same start sent again is refused', 'HAND_CONTINUATION_SEQUENCE_CHANGED' in again.stderr, again.stderr)
    check("before: and the table's next hand is refused for ever",
          ask(start(2, 101)).get('reason') == 'hand_permit_unresolved' and ask(start(3, 102)).get('reason') == 'hand_permit_unresolved')

    c.sql(MIGRATION.read_text())
    c.sql(MIGRATION.read_text())
    check('the migration installs, and installs again', True)
    again = ask(start(1, 100))
    check('after: the same start sent again is given the receipt of the first', {k: again[k] for k in ('ok', 'seq0', 'seq1')}
          == {k: first[k] for k in ('ok', 'seq0', 'seq1')} and again['begin'] == first['begin'], json.dumps(again))
    check('after: one hand is saved, once', one(saved) == '1|100|1')
    other = c.sql(start(1, 100, events=[{'type': 'X'}]), ok=False)
    check('a different sequence 1 under the same permit is refused', 'HAND_CONTINUATION_SEQUENCE_CHANGED' in other.stderr, other.stderr)

    c.sql(settle)
    copies = [c.popen() for _ in range(3)]
    for p in copies:
        p.stdin.write(start(4, 103))
        p.stdin.close()
    answers = [json.loads(p.stdout.read()) for p in copies]
    [p.wait() for p in copies]
    check('three copies at once: the same receipt three times, one hand', all(a['ok'] for a in answers)
          and len({json.dumps(a['seq1'], sort_keys=True) for a in answers}) == 1 and one(saved) == '1|103|1')
    moved_on = w.payload(4, 103, 2, [{'type': 'Y'}], True)
    c.sql(f"SELECT public.fn_f06_retain_hand_continuation('{w.T}','{w.G}','{w.TB}',103,2,{w.lit(moved_on)},'{hashlib.sha256(moved_on.encode()).hexdigest()}');")
    late = c.sql(start(4, 103), ok=False)
    check('a start that arrives after the hand moved on changes nothing', late.returncode != 0 and one(saved) == '1|103|2', late.stderr)

    c.sql(settle)
    check('a start without sequence 1 is answered twice as before', ask(start(5, 104, seq1=False)) == ask(start(5, 104, seq1=False)) and one(saved) == '1|104|0')
    c.sql(settle)
    c.sql(f"UPDATE public.table_seats SET stack=999 WHERE id='{w.SEATS[0][0]}'")
    changed = c.sql(start(6, 105), ok=False)
    check('a hand whose seats changed is refused and leaves no permit', 'HAND_CONTINUATION_ROSTER_CHANGED' in changed.stderr
          and one("SELECT count(*) FROM smarter_private.f06_hand_permits WHERE state='reserved'") == '0', changed.stderr)
    print('ALL PASS')
finally:
    c.stop()
