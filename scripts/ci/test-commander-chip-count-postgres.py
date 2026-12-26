#!/usr/bin/env python3
"""Disposable PostgreSQL proof: a chip count fits the chips the room issued.

Replays Club JAQK's Noon Turbo of December 22 (14 entries of 15,100; seven stacks
typed in by hand) with and without the migration, then the ways a real room
counts: one player at a time, table by table, rounded, twice, and with a reason.
"""
import json
import os
import shutil
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MIGRATION = next((ROOT / "supabase/migrations").glob("*_a_chip_count_fits_the_chips_the_room_issued.sql"))
BIN = Path(os.environ.get("PG_BIN", "/usr/lib/postgresql/17/bin"))
T = "00000000-0000-4000-8000-000000000001"
NOON = [85200, 50500, 125000, 33000, 5000, 36000, 99000]

# The two tables and the history trigger as production has them, 2026-12-25.
SCHEMA = """
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE TABLE public.commander_tournaments (id uuid PRIMARY KEY, status text, starting_chips integer, rebuy_chips integer, addon_chips integer, current_level integer DEFAULT 1);
CREATE TABLE public.commander_tournament_entries (id uuid PRIMARY KEY, tournament_id uuid, status text DEFAULT 'seated', current_chips integer,
  last_chip_count_at timestamptz, rebuy_count integer DEFAULT 0, addon_taken boolean DEFAULT false, metadata jsonb DEFAULT '{}');
CREATE TABLE public.commander_tournament_chip_history (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, tournament_id uuid, entry_id uuid, chips integer, level_index integer, recorded_at timestamptz DEFAULT now());
GRANT ALL ON public.commander_tournaments, public.commander_tournament_entries TO service_role;
CREATE FUNCTION public.commander_tournament_entries_record_chips() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NEW.current_chips IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND OLD.current_chips IS NOT DISTINCT FROM NEW.current_chips THEN RETURN NEW; END IF;
  INSERT INTO public.commander_tournament_chip_history (tournament_id, entry_id, chips, level_index, recorded_at)
  SELECT NEW.tournament_id, NEW.id, NEW.current_chips, t.current_level, now() FROM public.commander_tournaments t WHERE t.id = NEW.tournament_id;
  RETURN NEW;
END $$;
CREATE TRIGGER commander_tournament_entries_record_chips AFTER INSERT OR UPDATE ON public.commander_tournament_entries FOR EACH ROW EXECUTE FUNCTION public.commander_tournament_entries_record_chips();
"""


class Db:
    def __init__(self, root):
        self.root, self.data = root, root / "data"

    def run(self, *args):
        cmd = [str(BIN / args[0]), *args[1:]]
        if os.geteuid() == 0:
            cmd = ["runuser", "-u", "postgres", "--", *cmd]
        return subprocess.run(cmd, text=True, capture_output=True, cwd=self.root)

    def start(self):
        for args in (("initdb", "-A", "trust", "-U", "postgres", "-D", str(self.data)),
                     ("pg_ctl", "-D", str(self.data), "-w", "-l", str(self.root / "log"), "-o", f"-c listen_addresses='' -k {self.root}", "start")):
            done = self.run(*args)
            assert done.returncode == 0, done.stderr

    def sql(self, text, ok=True):
        done = self.run("psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=verbose", "-h", str(self.root), "-U", "postgres", "-c", text)
        if ok:
            assert done.returncode == 0, done.stderr
            return done.stdout.strip()
        return done.returncode == 0, done.stderr


def entry(n):
    return f"10000000-0000-4000-8000-{n:012d}"


def fresh(db, players=14, start=15100, status="paused"):
    db.sql("TRUNCATE commander_tournaments, commander_tournament_entries, commander_tournament_chip_history")
    db.sql(f"INSERT INTO commander_tournaments (id, status, starting_chips) VALUES ('{T}', '{status}', {start})")
    db.sql("INSERT INTO commander_tournament_entries (id, tournament_id, current_chips) VALUES "
           + ",".join(f"('{entry(n)}','{T}',{start})" for n in range(players)))


stamp = iter(range(1, 10**6))


def count(db, n, chips, reason=None, extra=""):
    """What pages/api/tournaments/[id]/entries/[entryId]/chips.js writes."""
    meta = {"chip_updated_at": f"count-{next(stamp)}"}
    if reason is not None:
        meta["chip_override"] = {"reason": reason, "by": "staff-1", "at": "now"}
    return db.sql(f"SET ROLE service_role; UPDATE commander_tournament_entries SET current_chips = {chips}, metadata = metadata || '{json.dumps(meta)}'{extra} WHERE id = '{entry(n)}'", ok=False)


def refused(result, text):
    ok, err = result
    assert not ok and "PT409" in err and text in err, err or "it was saved"
    return json.loads(err.split("DETAIL:")[1].splitlines()[0])


def saved(result):
    assert result[0], result[1]


def total(db):
    return int(db.sql("SELECT sum(current_chips) FROM commander_tournament_entries"))


def main():
    root = Path(tempfile.mkdtemp(prefix="cc-"))
    if os.geteuid() == 0:
        shutil.chown(root, "postgres")
    db = Db(root)
    try:
        db.start()
        db.sql(SCHEMA)

        # Before: every count is saved, and the event shows what Club JAQK saw.
        fresh(db)
        for n, chips in enumerate(NOON):
            saved(count(db, n, chips))
        assert total(db) == 539400, total(db)
        before = db.sql("SELECT md5(string_agg(e::text, '|' ORDER BY id)) FROM commander_tournament_entries e")

        db.sql(MIGRATION.read_text().replace("BEGIN;", "", 1).rsplit("COMMIT;", 1)[0])
        after = db.sql("SELECT md5(string_agg(e::text, '|' ORDER BY id)) FROM commander_tournament_entries e")
        assert before == after, "the migration changed a stored count"
        print("ok  before: 539,400 shown for 211,400 issued; the migration leaves that event alone")

        # After: the third stack is the first that cannot be true.
        fresh(db)
        saved(count(db, 0, 85200))
        saved(count(db, 1, 50500))
        told = refused(count(db, 2, 125000), "The Players Counted So Far Hold 260,700 Chips, But Only 211,400 Were Issued.")
        assert told == {"code": "CHIP_TOTAL_MISMATCH", "issued": 211400, "counted": 260700, "players_counted": 3, "players_left": 14}, told
        assert db.sql(f"SELECT current_chips FROM commander_tournament_entries WHERE id='{entry(2)}'") == "15100"
        print("ok  the Noon Turbo is stopped at its third count, with nothing saved")

        # A true count, one player at a time, winners first: never refused on the way.
        fresh(db)
        true = [85200, 50500, 33000, 5000, 7000, 7000, 7000, 4000, 4000, 3000, 2000, 2000, 1000, 700]
        assert sum(true) == 211400
        for n, chips in enumerate(true):
            saved(count(db, n, chips))
        assert total(db) == 211400
        print("ok  a true count goes in one player at a time, biggest stack first")

        # Rounded to the nearest 500 the total misses by a little.
        fresh(db)
        for n, chips in enumerate(true):
            saved(count(db, n, max(500, round((chips + 200) / 500) * 500)))
        print(f"ok  a rounded count of {total(db):,} is accepted")

        # Complete, but short.
        fresh(db, players=3, start=20000)
        saved(count(db, 0, 20000))
        saved(count(db, 1, 20000))
        told = refused(count(db, 2, 5000), "Every Player Is Counted And The Stacks Add Up To 45,000 Chips, But 60,000 Were Issued.")
        assert told["counted"] == 45000
        saved(count(db, 2, 20000))
        print("ok  a complete count that comes up short is refused, and the recount is saved")

        # The reason: long enough, kept with both totals, and good for one write.
        fresh(db, players=3, start=20000)
        refused(count(db, 0, 90000, reason="ok"), "Only 60,000 Were Issued")
        saved(count(db, 0, 90000, reason="Three rebuys were not entered"))
        meta = json.loads(db.sql(f"SELECT metadata FROM commander_tournament_entries WHERE id='{entry(0)}'"))
        assert meta["last_chip_override"] == {"reason": "Three rebuys were not entered", "by": "staff-1", "at": "now", "issued": 60000, "counted": 90000}, meta
        assert "chip_override" not in meta
        refused(count(db, 1, 30000), "Hold 120,000 Chips")
        # Coming down towards the truth is never refused, even while it is still too high.
        saved(count(db, 0, 80000))
        saved(count(db, 0, 30000))
        saved(count(db, 1, 30000))
        print("ok  a reason saves it once and is kept; a correction towards the truth needs none")

        # Rebuys and add-ons are issued chips.
        fresh(db, players=2, start=20000)
        refused(count(db, 0, 55000), "Only 40,000 Were Issued")
        saved(db.sql(f"UPDATE commander_tournament_entries SET current_chips = current_chips + 20000, rebuy_count = 1 WHERE id='{entry(1)}'", ok=False))
        saved(count(db, 0, 55000))
        # A bust, a refund and a seat are not counts.
        saved(db.sql(f"UPDATE commander_tournament_entries SET current_chips = 0, status = 'eliminated' WHERE id='{entry(1)}'", ok=False))
        refused(count(db, 0, 70000), "Only 60,000 Were Issued")
        saved(count(db, 0, 60000))
        print("ok  rebuys raise what may be counted, and a busted player's chips stay in it")

        # Yesterday's counts say nothing about today's.
        fresh(db, players=3, start=20000)
        saved(count(db, 0, 50000))
        db.sql("UPDATE commander_tournament_entries SET last_chip_count_at = now() - interval '31 minutes' WHERE last_chip_count_at IS NOT NULL")
        saved(count(db, 1, 50000))
        print("ok  a stack counted in an earlier round is not held against this one")

        # A player's own report is held to the same limit but never joins the count.
        fresh(db, players=3, start=20000)
        own = "UPDATE commander_tournament_entries SET current_chips = {c}, metadata = metadata || '{{\"last_self_reported\":\"{s}\"}}' WHERE id='{e}'"
        saved(db.sql(own.format(c=50000, s=1, e=entry(0)), ok=False))
        assert db.sql(f"SELECT last_chip_count_at IS NULL FROM commander_tournament_entries WHERE id='{entry(0)}'") == "t"
        saved(count(db, 1, 50000))
        refused(db.sql(own.format(c=70000, s=2, e=entry(0)), ok=False), "PT409")
        print("ok  a player's own report cannot exceed the chips issued and does not block the room")

        # Events not being played are not judged.
        for status in ("registration", "scheduled", "completed", "cancelled"):
            fresh(db, players=2, start=20000, status=status)
            saved(count(db, 0, 999999))
        print("ok  only an event in play is judged")

        # Two tablets at once: one wins, the other is told.
        fresh(db, players=4, start=20000)
        with ThreadPoolExecutor(4) as pool:
            results = list(pool.map(lambda n: count(db, n, 45000), range(4)))
        assert sum(ok for ok, _ in results) == 1, results
        print("ok  four counts of 45,000 sent together against 80,000 issued: one is saved")

        for role in ("anon", "authenticated", "service_role"):
            assert db.sql(f"SELECT has_function_privilege('{role}', 'public.commander_chip_count_fits_issued()', 'EXECUTE')") == "f", role
        print("ok  nobody can call the function directly")
    finally:
        db.run("pg_ctl", "-D", str(db.data), "-m", "immediate", "stop")
        shutil.rmtree(root, ignore_errors=True)


if __name__ == "__main__":
    main()
