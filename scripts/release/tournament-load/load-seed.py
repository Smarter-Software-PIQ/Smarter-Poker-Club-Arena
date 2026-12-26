#!/usr/bin/env python3
"""Load the Backup's Horse-only seed into the throwaway copy of the tournament load check.

Usage: load-seed.py <seed dir> <placeholders.sql> -- <psql command...>

The seed holds Horse accounts and platform structure, never a person's data
(server/standby/seed-extract.py). A table whose rows an unvalidated check
refuses is named and left empty: this copy is played once and deleted, and the
tables the field needs are counted below, so an empty one stops the check.
"""
import csv
import os
import subprocess
import sys

csv.field_size_limit(2**31 - 1)
MUST_LOAD = {"public.profiles", "public.clubs", "public.unions", "public.union_clubs", "public.club_members"}
MAX_LEFT_EMPTY = 25


def main():
    split = sys.argv.index("--")
    seed, placeholders = sys.argv[1:split]
    psql = sys.argv[split + 1:] + ["-v", "ON_ERROR_STOP=1", "-X", "-q"]

    def run(sql):
        done = subprocess.run(psql, input=sql, text=True, capture_output=True)
        return done.returncode, done.stderr.strip()

    def copy(relation, columns, path):
        with open(path, newline="") as source:
            source.readline()
            rows = source.read()
        if rows and not rows.endswith("\n"):
            rows += "\n"
        return f"COPY {relation} ({columns}) FROM STDIN WITH CSV;\n{rows}\\.\n"

    users = os.path.join(seed, "auth.users.csv")
    code, error = run(
        "SET session_replication_role = replica;\n"
        "CREATE TEMP TABLE h(id uuid, aud text, role text, created_at timestamptz);\n"
        + copy("h", "id,aud,role,created_at", users)
        + "INSERT INTO auth.users(id, aud, role, created_at, updated_at, email) "
        "SELECT id, aud, role, coalesce(created_at, now()), now(), 'load-' || id || '@example.invalid' FROM h "
        "ON CONFLICT DO NOTHING;"
    )
    if code:
        sys.exit(f"load-seed: auth.users: {error[:400]}")

    names = sorted(n[:-4] for n in os.listdir(seed) if n.endswith(".csv") and not n.startswith("._"))
    names.remove("auth.users")
    # club_members' own check reads clubs.
    names.insert(0, names.pop(names.index("public.clubs")))
    empty = []
    for name in names:
        path = os.path.join(seed, name + ".csv")
        schema, table = name.split(".", 1)
        relation = f'{schema}."{table}"'
        with open(path, newline="") as source:
            header = next(csv.reader(source))
        columns = ",".join(f'"{c}"' for c in header)
        code, error = run(
            # One table's triggers are suspended for its own load, as the Backup's
            # seed does. Replica mode would do on most tables, but production's
            # money tables refuse it on any Supabase database, this copy included.
            "BEGIN;\nCREATE TEMP TABLE _modes ON COMMIT DROP AS WITH RECURSIVE r(oid) AS ("
            f"SELECT '{relation}'::regclass::oid UNION ALL "
            "SELECT i.inhrelid FROM pg_inherits i JOIN r ON i.inhparent = r.oid) "
            "SELECT t.tgrelid, t.tgname, t.tgenabled FROM pg_trigger t JOIN r ON r.oid = t.tgrelid;\n"
            f"ALTER TABLE {relation} DISABLE TRIGGER ALL;\n"
            f"CREATE TEMP TABLE _seed (LIKE {relation}) ON COMMIT DROP;\n"
            + copy("_seed", columns, path)
            + "SELECT string_agg(quote_ident(attname), ',' ORDER BY attnum) AS c FROM pg_attribute "
            f"WHERE attrelid = '{relation}'::regclass AND attnum > 0 AND NOT attisdropped AND attgenerated = '' \\gset\n"
            f"INSERT INTO {relation} (:c) OVERRIDING SYSTEM VALUE SELECT :c FROM _seed;\n"
            "SELECT format('ALTER TABLE ONLY %s %s TRIGGER %I', tgrelid::regclass, CASE tgenabled "
            "WHEN 'D' THEN 'DISABLE' WHEN 'O' THEN 'ENABLE' WHEN 'R' THEN 'ENABLE REPLICA' "
            "ELSE 'ENABLE ALWAYS' END, tgname) FROM _modes \\gexec\nCOMMIT;\n"
        )
        if code:
            empty.append(name)
            print(f"left empty: {name}: {error.splitlines()[0][:200] if error else code}")
    if MUST_LOAD & set(empty) or len(empty) > MAX_LEFT_EMPTY:
        sys.exit(f"load-seed: {len(empty)} tables did not load, including {sorted(MUST_LOAD & set(empty))}")
    with open(placeholders) as source:
        code, error = run(source.read())
    if code:
        sys.exit(f"load-seed: placeholders: {error[-400:]}")
    code, error = run("ANALYZE;")
    if code:
        sys.exit(f"load-seed: analyze: {error[:400]}")
    print(f"loaded {len(names) - len(empty)} of {len(names)} seed tables")


if __name__ == "__main__":
    main()
