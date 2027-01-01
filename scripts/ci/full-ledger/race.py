#!/usr/bin/env python3
"""THE DOUBLE SAVE RACE: three copies of one hand save at the same instant move the chips once (2026-12-26).

The engine sends a hand save again when an answer is lost, so two copies of one hand can be in the database together.
This plays 40 real hands (20 at a cash table, 20 in a tournament) on the throwaway copy that holds production's own
functions and the world in world.sql. For each hand, three sessions keep it (fn_ca_retain_hand_submission) and then
three sessions settle it (fn_ca_commit_hand_submission), every one of them held at a closed gate and let go together.
Nothing in the money path is a stand-in: the settlement, the ledger and the hand record are production's.

One copy may do the work; the other two must answer replay. The stacks, the hand record and the commit receipt are
then counted from the tables themselves. What keeps the copies apart is the per-hand lock in
smarter_private.assert_retained_hand_submission: --without-lock takes it away first, and the race must then fail.

  race.py [--without-lock]      exit 0 fine, 1 a hand was saved twice or a copy was refused, 3 could not tell

REHEARSAL_ADMIN_PSQL is a superuser psql prefix for the throwaway copy. Never a production URL. Hands are committed,
so run it after anything that measures.
"""
import collections
import json
import os
import shlex
import subprocess
import sys

FINE, TWICE, UNKNOWN = 0, 1, 3
COPIES, HANDS, WON = 3, 20, 10


class Session:
    def __init__(self):
        self.p = subprocess.Popen([*shlex.split(os.environ["REHEARSAL_ADMIN_PSQL"]), "-X", "-qAt", "-f", "-"], text=True, bufsize=1,
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        self.ask("SET client_min_messages = error; SET search_path = public, extensions; SET statement_timeout = '60s';")

    def send(self, sql):
        # The marker is a query, because psql flushes what a query prints and does not flush an echo. It carries the
        # refusal, because an error printed on the other stream can arrive after the answer to the next question.
        self.p.stdin.write(sql + "\nSELECT 'DONE ' || :'SQLSTATE' || ' ' || CASE :'SQLSTATE' WHEN '00000' THEN '' ELSE :'LAST_ERROR_MESSAGE' END;\n")
        self.p.stdin.flush()

    def answer(self):
        lines = []
        for line in self.p.stdout:
            if line.startswith("DONE "):
                return "\n".join(lines).strip() if line.startswith("DONE 00000") else "ERROR " + line[5:].strip()
            lines.append(line.rstrip("\n"))
        raise EOFError("the session ended: " + "\n".join(lines)[-300:])

    def end(self):
        self.p.kill()

    def ask(self, sql):
        self.send(sql)
        return self.answer()


def together(gate, sessions, call):
    """Every session is waiting at one table lock before any may read it."""
    gate.ask("BEGIN; LOCK TABLE smarter_private.hand_submissions IN ACCESS EXCLUSIVE MODE;")
    for s in sessions:
        s.send(call)
    for _ in range(500):
        # With the per-hand lock in place one copy waits at the gate and the others wait for that copy.
        waiting = gate.ask("SELECT pg_stat_clear_snapshot(), pg_sleep(0.01); SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database();")
        if waiting.split()[-1] == str(len(sessions)):
            break
    else:
        raise RuntimeError(f"the copies did not all reach the gate: {waiting}")
    gate.ask("COMMIT;")
    answers = [s.answer() for s in sessions]
    # F06_HAND_DISPATCH_BUSY (55P03) is the database saying "ask again": the winner's per-hand lock is let go a moment
    # before its dispatch lock. The engine asks again, so this does too; the second answer is the one that is judged.
    for n, s in enumerate(sessions):
        for _ in range(5):
            if "F06_HAND_DISPATCH_BUSY" not in answers[n]:
                break
            answers[n] = s.ask(call)
    return answers


def judge(kind, hand, what, answers, faults):
    seen = collections.Counter()
    for a in answers:
        try:
            r = json.loads(a)
        except ValueError:
            faults.append(f"{kind} hand {hand}: a copy of the {what} was refused: {a.splitlines()[0][:200] if a else 'no answer'}")
            continue
        good = r.get("retained") is True if what == "keep" else r.get("success") is True and r.get("atomic_hand_commit") is True
        seen["replay" if good and r.get("replay") is True else "work" if good else "refused"] += 1
        if not good:
            faults.append(f"{kind} hand {hand}: a copy of the {what} answered {json.dumps(r)[:200]}")
    if (seen["work"], seen["replay"]) != (1, COPIES - 1):
        faults.append(f"{kind} hand {hand}: {seen['work']} copies of the {what} did the work and {seen['replay']} answered replay (expected 1 and {COPIES - 1})")


def main(argv):
    opened = [Session() for _ in range(COPIES + 1)]
    try:
        return race(argv, opened[0], opened[1:])
    finally:
        for s in opened:
            s.end()


def race(argv, gate, sessions):
    faults = []
    if "--without-lock" in argv:
        body = gate.ask("SELECT pg_get_functiondef('smarter_private.assert_retained_hand_submission(jsonb)'::regprocedure);")
        lines = [line for line in body.split("\n") if "pg_advisory_xact_lock" in line]
        if len(lines) != 1:
            print(f"COULD NOT TELL: expected one per-hand lock line in assert_retained_hand_submission, found {len(lines)}")
            return UNKNOWN
        gate.ask(body.replace(lines[0], "") + ";")
    seated = "SELECT count(*) FROM table_seats WHERE table_id = fullsize.id('cash') AND left_at IS NULL;"
    if gate.ask(seated) == "0":
        gate.ask("""SELECT atomic_table_buyin(fullsize.u(10 + n), fullsize.id('cash'), n + 1, 400, false, fullsize.id('club'), gen_random_uuid())
                      FROM generate_series(0, 5) n;""")
    if gate.ask(seated) != "6":
        print("COULD NOT TELL: the cash game could not be seated")
        return UNKNOWN
    # A tournament table has one hand permit in the world, so a second race on the same copy plays cash hands only.
    first = int(gate.ask("SELECT coalesce(max(hand_number), 1000000) + 1 FROM hand_atomic_commits WHERE table_id = fullsize.id('cash');"))
    hands = [("cash", "cash", first + n) for n in range(HANDS)]
    if first == 1000001:
        hands += [("tournament", f"rebuy{n + 1}", 2000001 + n) for n in range(HANDS)]
    for kind, table, number in hands:
        before = gate.ask(f"SELECT coalesce(max(stack), -1) FROM table_seats WHERE table_id = fullsize.id('{table}') AND seat_number = 1 AND left_at IS NULL;")
        request = gate.ask(f"SELECT fullsize.hand(fullsize.id('{table}'), {number}, {WON});").replace("'", "''")
        judge(kind, number, "keep", together(gate, sessions, f"SELECT fn_ca_retain_hand_submission('{request}'::jsonb);"), faults)
        judge(kind, number, "save", together(gate, sessions,
              f"SELECT fn_ca_commit_hand_submission(fullsize.id('hand' || fullsize.id('{table}') || {number}), 'fullsize', fullsize.id('lease'));"), faults)
        kept = gate.ask(f"""SELECT s.stack - {before} || ' ' || (SELECT count(*) FROM hand_history WHERE table_id = s.table_id AND hand_number = {number})
            || ' ' || (SELECT count(*) FROM hand_atomic_commits WHERE table_id = s.table_id AND hand_number = {number})
            FROM table_seats s WHERE s.table_id = fullsize.id('{table}') AND s.seat_number = 1 AND s.left_at IS NULL;""")
        if kept != f"{WON}.00 1 1":
            faults.append(f"{kind} hand {number} at {table}: chips won, hand records and receipts are {kept or 'missing'}, expected {WON}.00 1 1")
    if faults:
        print(f"SAVED TWICE OR REFUSED: {len(faults)} faults in {len(hands)} hands. The first ones:")
        print("\n".join("  " + f for f in faults[:8]))
        return TWICE
    print(f"FINE: {len(hands)} hands, {COPIES} copies of each save at once: chips moved once, one record and one receipt each, every extra copy answered replay.")
    return FINE


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except (EOFError, RuntimeError, OSError) as e:
        print(f"COULD NOT TELL: {e}")
        sys.exit(UNKNOWN)
