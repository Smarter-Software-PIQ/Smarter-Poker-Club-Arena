#!/usr/bin/env python3
"""One bounded read-only database read for the option guard's replay layer.

  GUARD_PSQL_RAW="<read-only psql command>" horse-guard-db-read.py <psql arguments...>

Runs `$GUARD_PSQL_RAW <arguments>` and passes its stdout through. Why it exists (2026-12-18): the replay
layer's reads ran psql with a server-side statement timeout only. On a connection that died without a
reset, psql waited for a reply that could never come: the guard hung until a person killed it, and passed
on the next try. Every read now has
  - a connect timeout (PGCONNECT_TIMEOUT, default 15 s; libpq reads it from the environment);
  - a wall-clock limit per attempt (GUARD_DB_WALL_SECONDS, default 360: the reads set a 300 s statement
    timeout, so a healthy slow read still finishes inside it);
  - at most GUARD_DB_ATTEMPTS attempts (default 3), waiting GUARD_DB_BACKOFF_SECONDS x attempt between
    them (default 5), and only for a failure that is the CONNECTION's: the wall-clock limit, psql's own
    connection exit code 2, or a connection message on stderr. A failed statement (a syntax error, a
    statement timeout, a permission refusal) is never retried: it is the read's answer.
Exit: 0 with the read's output; 76 DATABASE UNREACHABLE after the last attempt (and the file named by
GUARD_DB_UNREACHABLE_MARK, if set, is written so a caller whose pipeline hides the code can tell); any
other code is psql's own. It only ever runs the command it is given; it never writes to the database.
"""
import os, re, shlex, subprocess, sys, tempfile, time

EXIT_UNREACHABLE = 76
CONNECTION = re.compile(
    r"could not connect|connection to server|Connection refused|Connection reset|connection .*closed|"
    r"server closed the connection|SSL SYSCALL|SSL connection has been closed|could not translate host name|"
    r"timeout expired|No route to host|Operation timed out|Network is unreachable|terminating connection|"
    r"could not receive data from server|could not send data to server|the database system is (starting up|shutting down)",
    re.I)


def num(name, default):
    try: return float(os.environ.get(name, default))
    except ValueError: return float(default)


def main(argv):
    raw = os.environ.get('GUARD_PSQL_RAW', '').strip()
    if not raw:
        sys.stderr.write('horse-guard-db-read: GUARD_PSQL_RAW is not set\n'); return 64
    cmd = shlex.split(raw) + argv
    wall = num('GUARD_DB_WALL_SECONDS', 360); attempts = max(1, int(num('GUARD_DB_ATTEMPTS', 3))); backoff = num('GUARD_DB_BACKOFF_SECONDS', 5)
    env = dict(os.environ); env.setdefault('PGCONNECT_TIMEOUT', '15')
    why = ''
    for attempt in range(1, attempts + 1):
        with tempfile.TemporaryFile() as out, tempfile.TemporaryFile() as err:
            p = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=out, stderr=err, env=env, start_new_session=True)
            try:
                rc = p.wait(timeout=wall); timed_out = False
            except subprocess.TimeoutExpired:
                timed_out = True
                try: os.killpg(p.pid, 15)
                except OSError: pass
                try: p.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    try: os.killpg(p.pid, 9)
                    except OSError: pass
                    p.wait()
                rc = None
            err.seek(0); etext = err.read().decode('utf8', 'replace')
            if not timed_out and rc == 0:
                out.seek(0)
                while True:
                    chunk = out.read(1 << 20)
                    if not chunk: break
                    sys.stdout.buffer.write(chunk)
                sys.stdout.buffer.flush(); sys.stderr.write(etext); return 0
            connection = timed_out or rc == 2 or bool(CONNECTION.search(etext))
            if not connection:
                sys.stderr.write(etext); return rc if rc else 1
            why = (f'no answer in {wall:.0f} s' if timed_out else (etext.strip().splitlines() or [f'exit {rc}'])[-1])[:300]
            sys.stderr.write(f'horse-guard-db-read: attempt {attempt} of {attempts} failed on the connection: {why}\n')
        if attempt < attempts: time.sleep(backoff * attempt)
    sys.stderr.write(f'horse-guard-db-read: DATABASE UNREACHABLE after {attempts} attempts ({why}). Nothing was read; this is not a result.\n')
    mark = os.environ.get('GUARD_DB_UNREACHABLE_MARK')
    if mark:
        try: open(mark, 'w').write(why + '\n')
        except OSError: pass
    return EXIT_UNREACHABLE


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
