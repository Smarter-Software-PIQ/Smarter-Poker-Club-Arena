#!/usr/bin/env python3
"""A message commits its notification intent before reporting success.

Runs the exact old send, visibility, mirror, recipient guards and batch claimant
against the new migration in a private PostgreSQL 17. It reproduces the old
commit gap, then proves atomic send/fanout/replay, failures and lease races.
Only synthetic local data is written. No caller database URL, production
message, push provider, device token or endpoint is used.
"""
import hashlib
import json
import os
import pathlib
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time

ROOT = pathlib.Path(__file__).resolve().parents[2]
if sys.argv[1:] not in ([], ["--readback-only"]):
    raise SystemExit("usage: test-message-notification-intent.py [--readback-only]")
READBACK_ONLY = sys.argv[1:] == ["--readback-only"]
MIG = ROOT / "supabase/migrations"
SELF = MIG / "20261210202312_messenger_send_commits_notification_intent.sql"
FIX = ROOT / "scripts/ci/fixtures/messenger-notification"
# 20261211142617 (lane L2) finishes an exhausted pending push inside
# claim_push_outbox_batch and widens fn_mint_push_receipt's allowlist to
# new_message; its own proof is scripts/ci/test-push-receipt.py. Here it must
# install over the captured claim and leave every message claim behaviour intact.
# 20261218015640 stores a turned-off type's notification already read rather
# than dropping it, because fn_send_message_once reads its row back; here it
# must leave every message send intact, including to a recipient who turned
# New Messages off.
# 20261218141053 rewrites fn_accounting_correction_is_unverified from SQL to
# PL/pgSQL with the same body (a SECURITY DEFINER SQL function re-planned its
# join on every invoice visibility call); it installs over the captured helper
# and every invoice visibility check here must still pass.
# 20261219192232 adds partial B-tree index idx_social_messages_conv_live_newest
# on public.social_messages (conversation_id, created_at DESC, id DESC) WHERE
# COALESCE(is_deleted, false) = false; it installs over social_messages and
# leaves all message notification and claim semantics unchanged.
SUCCESSORS = ["20261211142617_an_exhausted_push_is_finished_by_its_claimant_and_join_and_m.sql",
              "20261218015640_turned_off_notification_types_stop_arriving.sql",
              # 20261218044832 keeps the bell switch and the legacy category columns
              # together; 20261218051241 adds snooze, phone-only and ops switches.
              # Both name 'new_message' in their type map; neither sends anything.
              "20261218044832_one_notification_switch_per_type.sql",
              "20261218051241_notification_snooze_phone_switch_and_ops_alert_switches.sql",
              # 20261218140843 stamps _push on turned-off and bell-only rows so they never reach push_outbox.
              "20261218140843_turned_off_and_phone_off_notifications_never_queue_a_phone_p.sql",
              "20261218141053_invoice_correction_check_keeps_its_plan_between_calls.sql",
              "20261219192232_social_messages_conv_live_newest_index.sql",
              # 20261220012922 copies older Settings-page offs into the bell switch once.
              "20261220012922_an_earlier_settings_off_carries_into_the_bell_switch.sql",
              # 20261221125043 adds idx_social_messages_conv_unread_live and
              # idx_push_outbox_accounting_notif_id_fk; index-only, preserves all message send/claim semantics.
              "20261221125043_cpu_wave2_messenger_unread_and_push_fk_indexes.sql",
              # 20261222002612 sets metadata-only fillfactor = 80 on public.push_outbox for HOT updates.
              "20261222002612_cpu_wave3_push_outbox_fillfactor.sql",
              # 20261224042900 adds idx_push_outbox_pending_delivery and idx_push_outbox_terminal_prune.
              "20261224042900_primetime_phase7_push_outbox_indexes.sql",
              "20261229130724_first_deposit_request_delivery_and_owner_tools.sql",
              # 20270101041530 keeps a club's or a game's notice inside its club. A message
              # is the recipient's own, so every send, claim and replay here is unchanged.
              "20270101041530_a_club_notification_stays_inside_its_club.sql",
              # 20270101163046 adds the empty club nudge to the same audience list, whole. A
              # message stays the recipient's own, so delivery here is unchanged.
              "20270101163046_an_owner_whose_club_is_still_empty_is_told_once.sql",
              # 20270101213734 adds three bell titles to the operational alert list. A
              # message has another type, so delivery here is unchanged.
              "20270101213734_a_restart_is_named_for_what_happened.sql",
              # 20270101231015 corrects the stored address of a club, in the fallback and in the
              # trigger that runs before every notice. A message carries its own address, unchanged.
              "20270101231015_a_stored_club_address_opens_the_club.sql"]
OWNED_FUNCTIONS = (
    "fn_send_message_once", "fn_claim_message_push",
    "fn_messenger_send_allowed", "fn_messenger_message_visible_to",
    "fn_messenger_invoice_visible_to", "fn_caller_is_engine",
    "fn_mirror_notification_to_push_outbox", "fn_notification_delivery_guard",
    "fn_platform_push_recipient_guard", "fn_is_owner_operational_notification",
    "fn_is_platform_operational_alert", "fn_is_platform_alert_recipient",
    "fn_notification_action_url", "fn_notification_fill_action_url", "sync_notification_read_state",
    "fn_accounting_correction_is_unverified", "fn_accounting_credit_change_contract_v1",
    "claim_push_outbox_batch", "requeue_stuck_push_outbox",
    "fn_ca_money_rpc_registry_guard", "fn_ca_money_rpc_writes_balances",
    "fn_ca_money_rpc_balance_columns",
)
PG = pathlib.Path(os.environ.get("PG_BIN", "/usr/lib/postgresql/17/bin"))
cluster = pathlib.Path(tempfile.mkdtemp(prefix="message-intent-"))
sock = cluster / "s"
sock.mkdir()
# A task-owned TMPDIR in a GitHub workspace is longer than a Unix socket's
# pathname limit (107 bytes on Linux, 103 on macOS). Decide before startup;
# never retry a failed server or fall back to a caller's database connection.
unix_socket_bytes = len(os.fsencode(str(sock / ".s.PGSQL.5432")))
unix_socket_limit = 103 if sys.platform == "darwin" else 107
use_tcp = os.environ.get("PGHOST") == "127.0.0.1" or unix_socket_bytes > unix_socket_limit
host = "127.0.0.1" if use_tcp else str(sock)
if use_tcp:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as reservation:
        reservation.bind(("127.0.0.1", 0))
        PORT = str(reservation.getsockname()[1])
else:
    PORT = "5432"
owner = ["runuser", "-u", "postgres", "--"] if os.geteuid() == 0 else []
if owner:
    shutil.chown(cluster, "postgres")
    shutil.chown(sock, "postgres")
env = dict(os.environ, LC_ALL="C", LANG="C")
PSQL = [str(PG / "psql"), "-X", "-qAt", "-v", "ON_ERROR_STOP=1",
        "-h", host, "-p", PORT, "-U", "postgres", "-d", "postgres"]
passed = 0


def run(args, sql=None, expect_success=True):
    r = subprocess.run([str(a) for a in args], input=sql, text=True,
                       capture_output=True, env=env, timeout=120)
    if expect_success and r.returncode != 0:
        raise RuntimeError(r.stdout + r.stderr)
    return r.stdout.strip() if expect_success else r


def q(sql):
    return run(PSQL, sql)


def check(name, ok, detail=""):
    global passed
    if not ok:
        raise AssertionError(f"FAIL: {name} {detail}")
    passed += 1
    print(f"PASS: {name}", flush=True)


def uid(n):
    return f"00000000-0000-0000-0000-{n:012d}"


def lit(value):
    return "NULL" if value is None else "'" + str(value).replace("'", "''") + "'"


A, B, C, D = (uid(n) for n in range(1, 5))
DIRECT, GROUP, SOLO = (uid(n) for n in range(101, 104))
_next = 1000


def request():
    global _next
    _next += 1
    return uid(_next)


def sqlsend(req, conv=DIRECT, sender=A, content="Fixture hello", preview="Fixture hello",
            message_type="text", metadata=None, legacy=False):
    args = [conv, sender, req, content, message_type,
            json.dumps({} if metadata is None else metadata)]
    if not legacy:
        args.append(preview)
    return "SELECT public.fn_send_message_once(" + ",".join(map(lit, args)) + ");"


def send(req=None, **kwargs):
    return json.loads(q(sqlsend(req or request(), **kwargs)))


def counts(req):
    return json.loads(q(f"""SELECT jsonb_build_object(
      'receipts',(SELECT count(*) FROM messenger_send_requests WHERE sender_id='{A}' AND request_id='{req}'),
      'messages',(SELECT count(*) FROM social_messages WHERE sender_id='{A}' AND request_id='{req}'),
      'notices',(SELECT count(*) FROM notifications WHERE data->>'message_id' IN
        (SELECT id::text FROM social_messages WHERE sender_id='{A}' AND request_id='{req}')),
      'pushes',(SELECT count(*) FROM push_outbox WHERE related_entity_id IN
        (SELECT id FROM notifications WHERE data->>'message_id' IN
          (SELECT id::text FROM social_messages WHERE sender_id='{A}' AND request_id='{req}')))
    );"""))


def claim(req, sender=A):
    raw = q(f"SELECT COALESCE(jsonb_agg(to_jsonb(o)),'[]'::jsonb) FROM fn_claim_message_push('{sender}','{req}') o;")
    return json.loads(raw)


def fail(sql, fragment, name):
    r = run(PSQL, sql, expect_success=False)
    check(name, r.returncode != 0 and fragment in r.stderr, r.stderr)


def concurrency(first_sql, second_sql):
    # The first transaction holds its locks long enough for the other real
    # PostgreSQL connection to contend; no network or provider is involved.
    proc = subprocess.Popen(PSQL, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, text=True, env=env)
    proc.stdin.write("BEGIN;\n" + first_sql + "\nSELECT pg_sleep(0.7);\nCOMMIT;")
    proc.stdin.close()
    time.sleep(0.2)
    second = q(second_sql)
    proc.wait(30)
    first = proc.stdout.read().strip()
    error = proc.stderr.read()
    if proc.returncode:
        raise RuntimeError(error)
    return first, second


def protected_change(sql):
    # New owners must be installed by this executable chain. A source search
    # alone is not a behavioral test; this guard prevents testing stale bodies.
    schema = r'(?:(?:"?public"?|"?smarter_private"?)\.)?'
    names = "|".join(map(re.escape, OWNED_FUNCTIONS))
    definition = re.compile(r'\b(?:CREATE\s+(?:OR\s+REPLACE\s+)?|ALTER\s+|DROP\s+)FUNCTION\s+'
                            r'(?:IF\s+EXISTS\s+)?' + schema + r'"?(?:' + names + r')"?\s*\(', re.I)
    relations = schema + r'"?(?:messenger_send_requests|social_messages|social_conversation_participants|notifications|push_outbox)\b"?'
    relation_ddl = re.compile(r'\b(?:CREATE\s+|ALTER\s+|DROP\s+)TABLE\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?(?:ONLY\s+)?' + relations, re.I)
    triggers = re.compile(r'\b(?:CREATE\s+(?:OR\s+REPLACE\s+)?|ALTER\s+|DROP\s+)(?:CONSTRAINT\s+)?TRIGGER\b[^;]*?\bON\s+' + relations, re.I)
    indexes = re.compile(r'\bCREATE\s+(?:UNIQUE\s+)?INDEX\b[^;]*?\bON\s+(?:ONLY\s+)?' + relations, re.I)
    source = re.sub(r"--[^\n]*", "", sql)
    # A privilege statement names its own objects; "GRANT EXECUTE" is not a
    # dynamic EXECUTE, and a GRANT on an unrelated function is not an ACL
    # change of an owned one merely because that body calls an owned helper
    # such as fn_caller_is_engine (2026-12-10, 20261211012506).
    privilege = re.compile(r"\b(?:GRANT|REVOKE)\b[^;]*;?", re.I)
    statements = privilege.findall(source)
    without_privileges = privilege.sub("", source)
    # Strip static non-owned CREATE [OR REPLACE] FUNCTION ... $tag$...$tag$
    # definitions that contain no EXECUTE statement before checking dynamic
    # DDL: an unrelated LANGUAGE sql function mentioning fn_caller_is_engine
    # alongside a separate DO block editing an unrelated function is not a
    # dynamic rewrite of an owned function (2026-12-21).
    static_fn = re.compile(
        r"\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\b[\s\S]*?(\$\w*\$)([\s\S]*?)\1[\s\S]*?;",
        re.I,
    )
    dynamic_source = static_fn.sub(
        lambda m: m.group(0)
        if definition.search(m.group(0)) or re.search(r"\bEXECUTE\b", m.group(2), re.I)
        else "",
        without_privileges,
    )
    # A dynamic rewrite of an owned function reads that function's own
    # definition: its signature is a quoted literal handed to the catalog
    # ('public.fn_claim_message_push(uuid,uuid)'::regprocedure). An owned
    # function merely CALLED inside a rewritten unrelated body is not one: on
    # 2026-12-25 the owner page route (fn_ca_a_real_alert_reaches_the_owner,
    # 20261225165344) began to call fn_send_message_once, which changes no
    # message delivery writer (20261225165344).
    owned_signature = re.compile(r"'" + schema + r'"?(?:' + names + r')"?\s*\(', re.I)
    dynamic = re.search(r"\bEXECUTE\b", dynamic_source, re.I) and re.search(
        r"pg_get_functiondef|regprocedure|to_regproc", dynamic_source, re.I) and owned_signature.search(dynamic_source)
    # The Alert Settings map names every notification type, new_message included,
    # and writes nothing. Written out whole with the installed new_message rows
    # it is not a producer (2026-12-31, 20261231084438); a map that moves
    # new_message to another switch changes delivery and is still refused.
    alert_map = re.compile(r"\bCREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.fn_notification_type_pref_key\(p_type\s+text\)"
                           r"[\s\S]*?(\$\w*\$)([\s\S]*?)\1", re.I)
    installed_rows = ["dm", "message", "messenger_message", "new_message"]
    produced = alert_map.sub(lambda m: "" if sorted(re.findall(r"\(\s*'(\w+)'\s*,\s*'new_message'\s*\)", m.group(2))) == installed_rows
                             and len(re.findall(r"'new_message'", m.group(2))) == 5 else m.group(0), source)
    event = re.search(r"""['"](?:message_receipt|new_message)['"]""", produced, re.I)
    retention = re.search(r'\b(?:DELETE\s+FROM|TRUNCATE\s+(?:TABLE\s+)?)\s*' + schema + r'"?messenger_send_requests\b', source, re.I)
    acl = any(
        re.search(r'\b(?:FUNCTION|TABLE)\b', statement, re.I) and (
            any(re.search(r'\b' + re.escape(name) + r'\b', statement, re.I) for name in OWNED_FUNCTIONS)
            or re.search(r'\bmessenger_send_requests\b', statement, re.I))
        for statement in statements)
    return bool(definition.search(source) or relation_ddl.search(source) or triggers.search(source)
                or indexes.search(source) or dynamic or event or retention or acl)


def writer_coverage():
    missed = []
    for path in sorted(MIG.glob("*.sql")):
        if not re.match(r"^\d{14}_", path.name) or path.name <= SELF.name:
            continue
        if protected_change(path.read_text()) and path.name not in SUCCESSORS:
            missed.append(path.name)
    check("every later message delivery writer joins the executable chain", not missed,
          "add successor + dependencies: " + ", ".join(missed))
    for label, sql in [
        ("quoted function", 'CREATE OR REPLACE FUNCTION "public"."fn_send_message_once"() RETURNS void AS $$SELECT$$ LANGUAGE sql;'),
        ("claim catalog edit", "DO $$BEGIN EXECUTE replace(pg_get_functiondef('public.fn_claim_message_push(uuid,uuid)'::regprocedure),'a','b'); END$$;"),
        ("visibility replacement", "ALTER FUNCTION public.fn_messenger_message_visible_to(uuid,uuid) SECURITY INVOKER;"),
        ("queue DDL", "ALTER TABLE public.push_outbox ADD COLUMN fixture text;"),
        ("notification trigger", "DROP TRIGGER fixture ON public.notifications;"),
        ("queue index", "CREATE INDEX fixture ON public.push_outbox(status);"),
        ("receipt cleanup", "DELETE FROM public.messenger_send_requests WHERE created_at<now();"),
        ("receipt truncate", "TRUNCATE TABLE messenger_send_requests;"),
        ("receipt permission", "GRANT SELECT ON TABLE messenger_send_requests TO authenticated;"),
        ("new producer", "INSERT INTO notifications(type) VALUES('new_message');"),
    ]:
        check("future-writer guard refuses unexecuted " + label, protected_change(sql))
    check("future-writer guard leaves an unrelated definer that calls an owned helper and states its own grants alone",
          not protected_change("CREATE OR REPLACE FUNCTION public.fn_unrelated() RETURNS boolean LANGUAGE sql AS $$SELECT public.fn_caller_is_engine()$$;\n"
                               "SELECT md5(pg_get_functiondef('public.fn_unrelated()'::regprocedure));\n"
                               "REVOKE ALL ON FUNCTION public.fn_unrelated() FROM PUBLIC, anon;\n"
                               "GRANT EXECUTE ON FUNCTION public.fn_unrelated() TO authenticated, service_role;"))
    check("future-writer guard refuses a grant on an owned function",
          protected_change("GRANT EXECUTE ON FUNCTION public.fn_claim_message_push(uuid,uuid) TO authenticated;"))
    check("future-writer guard leaves unrelated migrations alone",
          not protected_change("ALTER TABLE public.unrelated ADD COLUMN x text;"))
    check("future-writer guard leaves an unrelated definer that calls an owned helper alongside a DO edit of an unrelated function alone",
          not protected_change("CREATE OR REPLACE FUNCTION public.fn_unrelated() RETURNS boolean LANGUAGE sql AS $fn$SELECT public.fn_caller_is_engine()$fn$;\n"
                               "DO $edit$ DECLARE v text; BEGIN v := pg_get_functiondef('public.fn_other()'::regprocedure); EXECUTE v; END $edit$;"))
    check("future-writer guard leaves a DO edit of an unrelated function whose new body calls an owned writer alone",
          not protected_change("DO $patch$ DECLARE v text := pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure); BEGIN\n"
                               "EXECUTE replace(v, 'END LOOP;', $l$END LOOP; PERFORM public.fn_send_message_once(c, s, r, b, 'text', '{}');$l$); END $patch$;"))
    check("future-writer guard refuses a DO edit that reads an owned writer's definition",
          protected_change("DO $patch$ DECLARE v text := pg_get_functiondef('public.fn_send_message_once(uuid,uuid,uuid,text,text,jsonb)'::regprocedure); BEGIN\n"
                               "EXECUTE replace(v, 'a', 'b'); END $patch$;"))
    alert_map = ("CREATE OR REPLACE FUNCTION public.fn_notification_type_pref_key(p_type text) RETURNS text LANGUAGE sql AS $f$SELECT v FROM (VALUES "
                 "('new_message', '%s'), ('message', 'new_message'), ('dm', 'new_message'), ('messenger_message', 'new_message')) m(k, v)$f$;")
    check("future-writer guard leaves the alert switch map alone when messages keep their switch",
          not protected_change(alert_map % "new_message"))
    check("future-writer guard refuses an alert switch map that moves messages to another switch",
          protected_change(alert_map % "club_announcement"))
    check("future-writer guard refuses a producer beside an unchanged alert switch map",
          protected_change(alert_map % "new_message" + "\nINSERT INTO notifications(type) VALUES('new_message');"))
    check("future-writer guard does not mistake a line comment for a writer",
          not protected_change("-- CREATE FUNCTION public.fn_claim_message_push()\nSELECT 1;"))


SCHEMA = f"""
CREATE SCHEMA auth; CREATE SCHEMA extensions; CREATE SCHEMA smarter_private;
CREATE SCHEMA supabase_migrations;
CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY,name text);
CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
 $$SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS
 $$SELECT nullif(current_setting('request.jwt.claim.role',true),'')$$;
CREATE TABLE auth.users(id uuid PRIMARY KEY);
CREATE TABLE profiles(id uuid PRIMARY KEY,username text,avatar_url text);
CREATE TABLE social_conversations(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz DEFAULT now(),
 updated_at timestamptz DEFAULT now(),last_message_at timestamptz,last_message_preview text,
 is_group boolean DEFAULT false,context_entity_type text,context_entity_id uuid);
CREATE TABLE social_conversation_participants(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),conversation_id uuid REFERENCES social_conversations(id) ON DELETE CASCADE,
 user_id uuid REFERENCES profiles(id) ON DELETE CASCADE,joined_at timestamptz DEFAULT now(),
 UNIQUE(conversation_id,user_id));
CREATE TABLE social_messages(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),conversation_id uuid REFERENCES social_conversations(id),
 sender_id uuid REFERENCES profiles(id),content text NOT NULL,message_type text DEFAULT 'text',
 created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now(),
 is_edited boolean DEFAULT false,is_deleted boolean DEFAULT false,read_at timestamptz,
 media_metadata jsonb,request_id uuid);
CREATE INDEX social_messages_conversation_id_created_at_idx ON social_messages(conversation_id,created_at);
CREATE TABLE messenger_blocked(id uuid DEFAULT gen_random_uuid(),blocker_id uuid,blocked_id uuid,created_at timestamptz DEFAULT now());
CREATE TABLE messenger_send_requests(
 sender_id uuid NOT NULL,request_id uuid NOT NULL,conversation_id uuid NOT NULL,
 payload_hash text NOT NULL CHECK(length(payload_hash)=64),message_id uuid,
 created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(sender_id,request_id));
ALTER TABLE messenger_send_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY messenger_send_requests_service ON messenger_send_requests FOR ALL TO service_role USING(true) WITH CHECK(true);
REVOKE ALL ON messenger_send_requests FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON messenger_send_requests TO service_role;
INSERT INTO profiles(id,username,avatar_url) VALUES
 ('{A}','Fixture sender','/fixture-avatar.png'),('{B}','Fixture recipient',NULL),
 ('{C}','Fixture group member',NULL),('{D}','Fixture outsider',NULL);
INSERT INTO auth.users SELECT id FROM profiles;
INSERT INTO social_conversations(id,is_group) VALUES('{DIRECT}',false),('{GROUP}',true),('{SOLO}',true);
INSERT INTO social_conversation_participants(conversation_id,user_id) VALUES
 ('{DIRECT}','{A}'),('{DIRECT}','{B}'),('{GROUP}','{A}'),('{GROUP}','{B}'),('{GROUP}','{C}'),('{SOLO}','{A}');
"""
VISIBILITY_SCHEMA = """
ALTER TABLE settlement_invoices ADD COLUMN source_ledger_id uuid,ADD COLUMN to_entity_type text;
CREATE TABLE chip_ledger(id uuid,category text);
CREATE TABLE accounting_correction_documents(invoice_id uuid,source_ledger_id uuid,audience_user_ids uuid[]);
CREATE TABLE accounting_credit_change_documents_v1(invoice_id uuid,operation_receipt_id uuid,audience_user_ids uuid[]);
CREATE TABLE accounting_credit_reduction_operations_v1(id uuid);
CREATE TABLE accounting_cashier_events(invoice_id uuid,audience_user_ids uuid[]);
"""


try:
    run(owner + [PG / "initdb", "-D", cluster / "d", "-U", "postgres",
                 "--auth-local=trust", "--auth-host=" + ("trust" if use_tcp else "reject"),
                 "--no-locale", "--encoding=UTF8"])
    opts = f"-k '' -p {PORT} -c listen_addresses='127.0.0.1'" if use_tcp else f"-k {sock} -p {PORT} -c listen_addresses=''"
    try:
        run(owner + [PG / "pg_ctl", "-D", cluster / "d", "-l", cluster / "log", "-o", opts, "-w", "start"])
    except RuntimeError as error:
        # Capture the owning server's reason before finally removes this
        # private fixture. pg_ctl's generic refusal alone cannot diagnose CI.
        server_log = (cluster / "log").read_text() if (cluster / "log").exists() else "PostgreSQL produced no server log."
        raise RuntimeError(str(error) + "\nPostgreSQL startup log:\n" + server_log) from error
    expected_listen = "127.0.0.1" if use_tcp else ""
    check("private PostgreSQL uses only its own socket or isolated localhost port",
          q(f"SELECT current_setting('listen_addresses')={lit(expected_listen)} AND current_setting('port')='{PORT}';") == "t")
    print(f"POSTGRES_RUNTIME: {'isolated localhost' if use_tcp else 'private Unix socket'}; Unix pathname would be {unix_socket_bytes} bytes", flush=True)
    q(SCHEMA)
    q((FIX / "delivery.sql").read_text())
    q(VISIBILITY_SCHEMA)
    q((FIX / "invoice-visibility.sql").read_text())
    q((FIX / "live-functions.sql").read_text())
    q((FIX / "money-ddl.sql").read_text())
    pins = {
        "fn_send_message_once(uuid,uuid,uuid,text,text,jsonb)": "bc983bbf725dd3407aa6bc8bc7f32bfd",
        "fn_mirror_notification_to_push_outbox()": "84b7ebfb3d95d9bdfa21f18fe4732954",
        "fn_notification_delivery_guard()": "aa09aaa198ba86feba53cc17b423841a",
        "fn_platform_push_recipient_guard()": "8171ef1d7e87f03eecc3ba2517ae6404",
    }
    for signature, digest in pins.items():
        got = q(f"SELECT md5(pg_get_functiondef('public.{signature}'::regprocedure));")
        check("real installed fixture " + signature, got == digest, got)

    oldreq = request()
    old = send(oldreq, legacy=True)
    check("BEFORE: old six-argument message succeeds with no durable notice or push",
          counts(oldreq) == {"receipts": 1, "messages": 1, "notices": 0, "pushes": 0})
    check("BEFORE: cached original request cannot repair its missing notification",
          send(oldreq, legacy=True)["replayed"] is True and counts(oldreq)["pushes"] == 0)

    q(SELF.read_text())
    q("INSERT INTO supabase_migrations.schema_migrations(version,name) VALUES('20261210202312','messenger_send_commits_notification_intent');")
    proof = json.loads(q((ROOT / "scripts/ops/verify-message-notification-intent.sql").read_text()))
    check("maintained readback proves installed bodies, ACLs, nullable receipt and history",
          all(proof[key] is True for key in ["migration_recorded", "all_three_bodies_exact",
              "arguments_compatible", "function_configuration_exact", "service_only_acls", "receipt_contract"]))
    original_constraint = next(c["definition"] for c in proof["receipt_table"]["constraints"]
                               if c["name"] == "messenger_send_notification_ids_one_dimension")
    print("READBACK_CONSTRAINT: " + original_constraint, flush=True)
    # A matching name and validated flag do not prove the intended rule. This
    # corruption lives only in our private fixture and runs in normal CI too.
    q("ALTER TABLE messenger_send_requests DROP CONSTRAINT messenger_send_notification_ids_one_dimension;"
      "ALTER TABLE messenger_send_requests ADD CONSTRAINT messenger_send_notification_ids_one_dimension CHECK(true);")
    corrupt = json.loads(q((ROOT / "scripts/ops/verify-message-notification-intent.sql").read_text()))
    check("readback refuses a same-name validated CHECK(true)",
          corrupt["receipt_table"]["delivery_ids_constraint_validated"] is True
          and corrupt["receipt_table"]["delivery_ids_constraint_exact"] is False
          and corrupt["receipt_contract"] is False)
    q("ALTER TABLE messenger_send_requests DROP CONSTRAINT messenger_send_notification_ids_one_dimension;"
      "ALTER TABLE messenger_send_requests ADD CONSTRAINT messenger_send_notification_ids_one_dimension " + original_constraint + ";")
    restored = json.loads(q((ROOT / "scripts/ops/verify-message-notification-intent.sql").read_text()))
    check("readback accepts the exact original constraint restored locally",
          restored["receipt_contract"] is True
          and restored["receipt_table"]["delivery_ids_constraint_exact"] is True)
    if READBACK_ONLY:
        print(f"PASS: {passed} focused readback checks", flush=True)
        raise SystemExit(0)
    # The successor pins production's fn_mint_push_receipt, which this
    # message fixture does not otherwise need: rebuild that exact preimage from
    # the successor's own body (one allowlist line differs) and prove its md5.
    successor_sql = (MIG / SUCCESSORS[0]).read_text()
    start = successor_sql.index("CREATE OR REPLACE FUNCTION public.fn_mint_push_receipt(")
    mint_new = successor_sql[start:successor_sql.index("$function$;", start) + len("$function$;")]
    widened = mint_new[mint_new.index("       OR o.event IN ("):mint_new.index("     );\n  IF v_recipient")]
    q(mint_new.replace(widened, "       OR o.event IN ('cashout_overdue', 'cashout_prebreach_warning', 'notice_board_mention', 'notice_board_reply')\n"))
    check("the device receipt mint preimage is production's definition",
          q("SELECT md5(pg_get_functiondef('public.fn_mint_push_receipt(uuid,uuid,text)'::regprocedure));") == "1f60843ad482e2fb03127f1e509cf69d")
    # 20261218015640 pins production's set_push_type_pref and reads
    # notification_preferences: install the recorded preimage byte for byte.
    q("CREATE TABLE public.notification_preferences(user_id uuid PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,"
      " push_type_prefs jsonb DEFAULT '{}'::jsonb, updated_at timestamptz);")
    setter = (MIG / "20260819225624_set_push_type_pref_accept_server_user_id.sql").read_text()
    setter_start = setter.index("CREATE OR REPLACE FUNCTION public.set_push_type_pref(")
    q(setter[setter_start:setter.index("$fn$;", setter_start) + len("$fn$;")])
    q("CREATE TABLE IF NOT EXISTS public.user_notification_preferences(user_id uuid PRIMARY KEY, tournament_reminders boolean DEFAULT true, social_mentions boolean DEFAULT true, friend_activity boolean DEFAULT false, venue_alerts boolean DEFAULT true, home_game_rsvp_confirmations boolean DEFAULT true, home_game_reminders boolean DEFAULT true, home_game_announcements boolean DEFAULT true, home_game_host_requests boolean DEFAULT true, home_game_new_game_posted boolean DEFAULT true, home_game_cancellations boolean DEFAULT true, home_game_post_likes boolean DEFAULT true, home_game_post_comments boolean DEFAULT true, live_notifications boolean DEFAULT true, messenger_alerts boolean DEFAULT true, daily_challenges boolean DEFAULT true, diamond_rewards boolean DEFAULT true, club_updates boolean DEFAULT true, daily_mission_reminders boolean DEFAULT false, updated_at timestamptz);")
    for successor in SUCCESSORS:
        if successor.startswith("20261229130724_"):
            q((FIX / "deposit.sql").read_text())
        if successor.startswith("20270101041530_"):
            q((FIX / "club-notice.sql").read_text())
            # Later migrations taught the guard about notices and club joins, which this
            # chain does not install: put production's own body in front of its successor.
            q((ROOT / "tests/unit/fixtures/notification-guard-installed-20261231.sql").read_text())
        if successor.startswith("20270101213734_"):
            q((FIX / "restart-title.sql").read_text())
        if successor.startswith("20270101163046_"):
            q((FIX / "empty-club.sql").read_text())
            # It pins the rule that closes an empty club and the run that applies it.
            for source, name in [("20261231085204_an_abandoned_club_closes_itself_after_seven_days.sql", "abandoned_club_reason"),
                                 ("20261231175831_a_closed_club_notice_opens_the_lobby.sql", "close_abandoned_clubs_tick")]:
                text = (MIG / source).read_text()
                begin = text.index(f"CREATE OR REPLACE FUNCTION smarter_private.{name}(")
                q(text[begin:text.index("$function$;", begin) + len("$function$;")])
        if successor.startswith("20270101231015_"):
            q((FIX / "club-address.sql").read_text())
            installed = (ROOT / "tests/unit/fixtures/notification-address-installed-20270101.sql").read_text()
            q(installed[installed.index("CREATE OR REPLACE FUNCTION public.fn_ca_promo_only_heater_scan("):])
        q((MIG / successor).read_text())
    writer_coverage()
    rakeback = q(f"INSERT INTO notifications(user_id,type,title,message,link,data) VALUES ('{B}','rakeback_received','Weekly Rakeback Received','x',"
                 f"'/club/{SOLO}',jsonb_build_object('club_id','{SOLO}')) RETURNING id;")
    check("a notice stored with a club's old address opens the club from the bell and from the phone",
          q(f"SELECT n.link||' '||o.url FROM notifications n JOIN push_outbox o ON o.related_entity_id=n.id WHERE n.id='{rakeback}';")
          == " ".join([f"/hub/club-arena/clubs/{SOLO}"] * 2))
    q(f"DELETE FROM push_outbox WHERE related_entity_id='{rakeback}'; DELETE FROM notifications WHERE id='{rakeback}';")
    check("a first deposit alert reaches the real mirror once with a private preview and a personal thread",
          q(f"""BEGIN;
            INSERT INTO clubs(id,owner_id) VALUES('{SOLO}','{B}');
            INSERT INTO push_subscriptions VALUES('{B}',true);
            INSERT INTO smarter_private.promo_deposit_requests(id,club_id,scope,host_id,user_id,dm_message_id,terms)
              SELECT '{GROUP}','{SOLO}','club','{SOLO}','{A}',id,'{{}}' FROM social_messages
              WHERE conversation_id='{DIRECT}' AND sender_id='{A}' LIMIT 1;
            DO $$ BEGIN PERFORM smarter_private.deposit_notice('{GROUP}','{B}','request'); END $$;
            SELECT count(*)=1 AND bool_and(o.recipient_user_id='{B}' AND o.event='new_message'
              AND o.title='New Club Request' AND o.body='Open Your Inbox To Review A Club Request.'
              AND o.url LIKE '/hub/messenger?conversation={DIRECT}&message=%')
              FROM notifications n JOIN push_outbox o ON o.related_entity_id=n.id
              WHERE n.data->>'request_id'='{GROUP}';
            ROLLBACK;""") == "t")
    check("money DDL guard remained enabled with all 25 protected column names",
          q("SELECT (SELECT evtenabled<>'D' FROM pg_event_trigger WHERE evtname='ab_ca_money_rpc_registered') AND cardinality(fn_ca_money_rpc_balance_columns())=25;") == "t")
    check("old send body is unchanged after installation",
          q("SELECT md5(pg_get_functiondef('public.fn_send_message_once(uuid,uuid,uuid,text,text,jsonb)'::regprocedure));") == pins["fn_send_message_once(uuid,uuid,uuid,text,text,jsonb)"])
    for signature in ["fn_send_message_once(uuid,uuid,uuid,text,text,jsonb)",
                      "fn_send_message_once(uuid,uuid,uuid,text,text,jsonb,text)", "fn_claim_message_push(uuid,uuid)"]:
        check("service-only ACL " + signature,
              q(f"SELECT NOT has_function_privilege('anon','{signature}','EXECUTE') AND NOT has_function_privilege('authenticated','{signature}','EXECUTE') AND has_function_privilege('service_role','{signature}','EXECUTE');") == "t")
    check("new overload has seven required arguments",
          q("SELECT pronargs=7 AND pronargdefaults=0 FROM pg_proc WHERE oid='fn_send_message_once(uuid,uuid,uuid,text,text,jsonb,text)'::regprocedure;") == "t")
    check("legacy receipts never backfill or pretend notification proof",
          send(oldreq)["notifications_committed"] is False and send(oldreq)["push_outbox_ids"] == [])
    check("receipt rows remain inaccessible to browser roles",
          q("SELECT relrowsecurity AND NOT has_table_privilege('authenticated',oid,'SELECT,INSERT,UPDATE,DELETE') AND NOT has_table_privilege('anon',oid,'SELECT,INSERT,UPDATE,DELETE') FROM pg_class WHERE oid='messenger_send_requests'::regclass;") == "t")
    fail("SET request.jwt.claim.role='authenticated';" + sqlsend(request()), "Server Only", "runtime engine guard rejects browser context")
    fail(sqlsend(request(), preview=None), "Invalid Message Notification Preview", "missing safe preview refuses before message commit")
    fail(sqlsend(request(), preview="x" * 501), "Invalid Message Notification Preview", "oversize safe preview refuses before message commit")

    req = request()
    first = send(req, content="[MEDIA fixture source]", preview="Sent A Photo")
    ids = first["push_outbox_ids"]
    check("first send commits message, request, notification and outbox together",
          first["notifications_committed"] is True and first["replayed"] is False and
          counts(req) == {"receipts": 1, "messages": 1, "notices": 1, "pushes": 1})
    check("canonical notice/outbox identity and display metadata are preserved",
          q(f"""SELECT n.id=o.id AND n.user_id='{B}' AND n.actor_id='{A}'
            AND n.type='new_message' AND n.title='Message from Fixture sender'
            AND n.message='Sent A Photo' AND o.body=n.message AND o.icon_url='/fixture-avatar.png'
            AND o.tag='msg-{DIRECT}' AND n.data->>'_push'='message_receipt'
            AND n.data->>'message_id'='{first["message_id"]}'
            AND o.url='/hub/messenger?c={DIRECT}' AND n.action_url=o.url AND n.link=o.url
            FROM notifications n JOIN push_outbox o ON o.id=n.id WHERE n.id='{ids[0]}';""") == "t")
    check("actual generic mirror skips the new marker without a second queue row",
          q(f"SELECT count(*)=1 FROM push_outbox WHERE related_entity_id='{ids[0]}';") == "t")
    retry = send(req, content="[MEDIA fixture source]", preview="A changed safe preview")
    check("same request returns exact stable delivery IDs without rewriting preview",
          retry["replayed"] is True and retry["push_outbox_ids"] == ids and counts(req)["pushes"] == 1 and
          q(f"SELECT message FROM notifications WHERE id='{ids[0]}';") == "Sent A Photo")
    fail(sqlsend(req, content="conflicting body"), "Conflicts With Previous Send", "sender/request payload conflict refuses")
    fail(sqlsend(req, conv=GROUP, content="[MEDIA fixture source]"), "Conflicts With Previous Send", "sender/request conversation conflict refuses")
    q(f"UPDATE social_messages SET content='edited later',is_edited=true,is_deleted=true WHERE id='{first['message_id']}';")
    check("replay survives later content edit and deletion without recreating event",
          send(req, content="[MEDIA fixture source]")["push_outbox_ids"] == ids and counts(req)["pushes"] == 1)
    q(f"DELETE FROM push_outbox WHERE id='{ids[0]}'; DELETE FROM notifications WHERE id='{ids[0]}';")
    check("replay retains immutable IDs after delivery-history pruning without resending",
          send(req, content="[MEDIA fixture source]")["push_outbox_ids"] == ids and counts(req)["pushes"] == 0)
    other_sender = send(req, sender=B)
    check("request UUID is correctly scoped to its sender", other_sender["message_id"] != first["message_id"])

    groupreq = request()
    group = send(groupreq, conv=GROUP)
    check("group send notifies each other visible participant once", len(group["push_outbox_ids"]) == 2 and
          q(f"SELECT array_agg(user_id ORDER BY user_id)=ARRAY['{B}','{C}']::uuid[] FROM notifications WHERE data->>'message_id'='{group['message_id']}';") == "t")
    q(f"SELECT public.set_push_type_pref('new_message', false, '{B}');")
    offreq = request()
    off = send(offreq)
    check("a recipient who turned New Messages off still lets the message send, stored already read",
          off["notifications_committed"] is True and counts(offreq)["messages"] == 1 and
          q(f"SELECT bool_and(read AND is_read AND data->>'turned_off'='true') FROM notifications WHERE user_id='{B}' AND data->>'message_id'='{off['message_id']}';") == "t")
    q(f"SELECT public.set_push_type_pref('new_message', true, '{B}');")
    q(f"SELECT public.set_notification_snooze('new_message', now() + interval '1 hour', '{B}');")
    snoozereq = request()
    snoozed = send(snoozereq)
    check("a recipient who snoozed New Messages still lets the message send, stored already read",
          snoozed["notifications_committed"] is True and counts(snoozereq)["messages"] == 1 and
          q(f"SELECT bool_and(read AND data->>'turned_off'='true') FROM notifications WHERE user_id='{B}' AND data->>'message_id'='{snoozed['message_id']}';") == "t")
    q(f"SELECT public.set_notification_snooze('new_message', NULL, '{B}');")
    # 20261218140843: a turned-off or bell-only row never reaches push_outbox,
    # so no reader of the queue can buzz a phone for it. Both go through the
    # real trg_mirror_notification_to_push_outbox installed above.
    q(f"SELECT public.set_push_type_pref('bonus', false, '{B}');")
    q(f"SELECT public.set_notification_phone_pref('achievement', false, '{B}');")
    off_id = q(f"INSERT INTO notifications(user_id,type,title,message,data) VALUES ('{B}','bonus','Bonus Landed','x','{{}}'::jsonb) RETURNING id;")
    phone_id = q(f"INSERT INTO notifications(user_id,type,title,message,data) VALUES ('{B}','achievement','Trophy','x','{{}}'::jsonb) RETURNING id;")
    on_id = q(f"INSERT INTO notifications(user_id,type,title,message,data) VALUES ('{B}','vip','VIP','x','{{}}'::jsonb) RETURNING id;")
    check("a turned-off type is stored read and never queued for the phone",
          q(f"SELECT read AND data->>'_push'='turned_off' FROM notifications WHERE id='{off_id}';") == "t" and
          q(f"SELECT count(*) FROM push_outbox WHERE related_entity_id='{off_id}';") == "0")
    check("a bell-only type stays unread in the bell and is never queued for the phone",
          q(f"SELECT NOT read AND data->>'_push'='phone_off' AND data->>'turned_off' IS NULL FROM notifications WHERE id='{phone_id}';") == "t" and
          q(f"SELECT count(*) FROM push_outbox WHERE related_entity_id='{phone_id}';") == "0")
    check("a type that is on still queues its phone push",
          q(f"SELECT count(*) FROM push_outbox WHERE related_entity_id='{on_id}';") == "1" and
          q(f"SELECT data->>'_push' IS NULL FROM notifications WHERE id='{on_id}';") == "t")
    q(f"SELECT public.set_push_type_pref('bonus', true, '{B}');")
    q(f"SELECT public.set_notification_phone_pref('achievement', true, '{B}');")
    onreq = request()
    on = send(onreq)
    check("turning New Messages back on delivers the next message unread",
          q(f"SELECT bool_and(NOT read AND data->>'turned_off' IS NULL) FROM notifications WHERE user_id='{B}' AND data->>'message_id'='{on['message_id']}';") == "t")
    # 20261220012922: an "off" saved in a Settings-page column before the
    # follow trigger existed becomes the bell switch. Seed one the way the old
    # page left it (column false, switch empty, follow trigger not fired), then
    # run the real migration again.
    q(f"SELECT set_config('ca.notif_pref_sync','on',false); "
      f"INSERT INTO user_notification_preferences(user_id, daily_mission_reminders) VALUES ('{C}', false) "
      f"ON CONFLICT (user_id) DO UPDATE SET daily_mission_reminders = false; "
      f"UPDATE notification_preferences SET push_type_prefs = '{{}}'::jsonb WHERE user_id='{C}';")
    old_dm = q(f"SET ca.notif_pref_sync = 'on'; INSERT INTO notifications(user_id,type,title,message,data,read,is_read) "
               f"VALUES ('{C}','daily_challenge','Daily Missions Are Live','x','{{}}'::jsonb,false,false) RETURNING id;").splitlines()[-1]
    q(f"UPDATE notifications SET read=false, is_read=false WHERE id='{old_dm}';")
    check("before the backfill an older Settings off is not yet a bell switch",
          q(f"SELECT NOT public.fn_notification_pref_off((SELECT push_type_prefs FROM notification_preferences WHERE user_id='{C}')->'daily_challenge');") == "t")
    q((MIG / "20261220012922_an_earlier_settings_off_carries_into_the_bell_switch.sql").read_text())
    check("an older Settings off becomes the bell switch and its unread row is marked read",
          q(f"SELECT (push_type_prefs->'daily_challenge') = 'false'::jsonb FROM notification_preferences WHERE user_id='{C}';") == "t" and
          q(f"SELECT read AND is_read FROM notifications WHERE id='{old_dm}';") == "t")
    q(f"SELECT public.set_push_type_pref('daily_challenge', true, '{C}');")
    callreq = request()
    call = send(callreq, content="[CALL_RECEIPT]fixture", preview=None)
    check("call receipt deliberately commits empty delivery IDs", call["notifications_committed"] is True and call["push_outbox_ids"] == [] and counts(callreq)["notices"] == 0)
    solo = send(conv=SOLO)
    check("solo group deliberately commits empty delivery IDs", solo["notifications_committed"] is True and solo["push_outbox_ids"] == [])

    # Real visibility function and dependency bodies: ordinary private invoice
    # receipts addressed to B are invisible to C. No invoice issuance is run.
    invoice = uid(8001)
    q(f"INSERT INTO settlement_invoices(id,invoice_type,to_entity_type) VALUES('{invoice}','weekly_settlement','player');"
      f"INSERT INTO accounting_invoice_deliveries(invoice_id,recipient_id,delivery_mode,message_id) VALUES('{invoice}','{B}','immediate','{group['message_id']}');")
    check("real private invoice predicate admits only its addressed participant",
          q(f"SELECT fn_messenger_message_visible_to('{group['message_id']}','{B}') AND NOT fn_messenger_message_visible_to('{group['message_id']}','{C}');") == "t")
    q(f"UPDATE accounting_invoice_deliveries SET delivery_mode='weekly_detail' WHERE invoice_id='{invoice}';")
    check("real archived invoice predicate suppresses immediate visibility",
          q(f"SELECT NOT fn_messenger_message_visible_to('{group['message_id']}','{B}');") == "t")
    q(f"DELETE FROM accounting_invoice_deliveries WHERE invoice_id='{invoice}';")
    check("real visibility rejects outsiders", q(f"SELECT NOT fn_messenger_message_visible_to('{group['message_id']}','{D}');") == "t")
    q(f"DELETE FROM social_conversation_participants WHERE conversation_id='{GROUP}' AND user_id='{C}';")
    removed = send(conv=GROUP)
    check("recipient removal before send cannot receive a notification", len(removed["push_outbox_ids"]) == 1)
    fail(sqlsend(request(), sender=D), "Cannot Send", "nonparticipant sender cannot commit")
    q(f"INSERT INTO messenger_blocked(blocker_id,blocked_id) VALUES('{B}','{A}');")
    fail(sqlsend(request()), "Cannot Send", "recipient block prevents message and notification together")
    q("DELETE FROM messenger_blocked;")

    # The real generic cap suppresses its own mirror. The owning message path
    # still commits its canonical intent; delivery preferences remain external.
    q(f"INSERT INTO push_outbox(recipient_user_id,title,body,status) SELECT '{B}','Fixture pending','Fixture pending','pending' FROM generate_series(1,21);")
    capped = send()
    check("generic pending cap does not lose a committed message intent", len(capped["push_outbox_ids"]) == 1 and
          q(f"SELECT status='pending' FROM push_outbox WHERE id='{capped['push_outbox_ids'][0]}';") == "t")

    # A raised error AND a BEFORE trigger RETURN NULL must never report success.
    faults = [
        ("social_messages", "INSERT", "", "message"),
        ("messenger_send_requests", "INSERT", "", "request insert"),
        ("messenger_send_requests", "UPDATE", "WHEN (NEW.message_id IS DISTINCT FROM OLD.message_id)", "message receipt"),
        ("notifications", "INSERT", "", "notification"),
        ("push_outbox", "INSERT", "", "outbox"),
        ("messenger_send_requests", "UPDATE", "WHEN (NEW.notification_ids IS DISTINCT FROM OLD.notification_ids)", "delivery receipt"),
    ]
    for table, operation, condition, label in faults:
        for silent in [False, True]:
            faultreq = request()
            action = "RETURN NULL;" if silent else "RAISE EXCEPTION 'fixture persistence refused';"
            q(f"CREATE FUNCTION fixture_refuse() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN {action} END$$;"
              f"CREATE TRIGGER zz_fixture_refuse BEFORE {operation} ON {table} FOR EACH ROW {condition} EXECUTE FUNCTION fixture_refuse();")
            outcome = run(PSQL, sqlsend(faultreq), expect_success=False)
            check(label + (" silent suppression" if silent else " error") + " cannot report success", outcome.returncode != 0)
            check(label + " failure rolls back the entire send", counts(faultreq) == {"receipts": 0, "messages": 0, "notices": 0, "pushes": 0})
            q(f"DROP TRIGGER zz_fixture_refuse ON {table}; DROP FUNCTION fixture_refuse();")
            recovered = send(faultreq)
            check(label + " retry commits exactly one canonical intent", recovered["notifications_committed"] is True and counts(faultreq)["pushes"] == 1)

    racereq = request()
    a, b = concurrency(sqlsend(racereq), sqlsend(racereq))
    one, two = json.loads(a.splitlines()[0]), json.loads(b)
    check("concurrent original requests serialize one message and one fanout",
          one["message_id"] == two["message_id"] and one["push_outbox_ids"] == two["push_outbox_ids"] and
          sorted([one["replayed"], two["replayed"]]) == [False, True] and counts(racereq)["pushes"] == 1)

    # Claim tests start with no unrelated pending rows so the real global batch
    # competes for exactly the same durable intent.
    q("UPDATE push_outbox SET status='sent',sent_at=now() WHERE status='pending';")
    targetreq = request()
    target = send(targetreq)
    check("wrong sender cannot claim another sender's receipt", claim(targetreq, B) == [])
    check("unknown request cannot claim arbitrary pending rows", claim(request()) == [])
    rows = claim(targetreq)
    lease = rows[0]
    check("targeted claim owns one receipt-bound row and increments one attempt",
          len(rows) == 1 and lease["id"] == target["push_outbox_ids"][0] and lease["status"] == "processing" and lease["attempts"] == 1)
    check("returned exact microsecond lease roundtrips without normalization",
          q(f"SELECT claimed_at={lit(lease['claimed_at'])}::timestamptz FROM push_outbox WHERE id='{lease['id']}';") == "t")
    check("repeated targeted claim cannot resend a processing row", claim(targetreq) == [])
    q(f"UPDATE push_outbox SET status='pending' WHERE id='{lease['id']}';")
    secondlease = claim(targetreq)[0]
    check("a later claim has a distinct lease", secondlease["claimed_at"] != lease["claimed_at"])
    stale = q(f"UPDATE push_outbox SET status='sent',sent_at=now() WHERE id='{lease['id']}' AND status='processing' AND claimed_at={lit(lease['claimed_at'])}::timestamptz RETURNING id;")
    check("stale claimant cannot finalize a later lease", stale == "")
    current = q(f"UPDATE push_outbox SET status='sent',sent_at=now() WHERE id='{lease['id']}' AND status='processing' AND claimed_at={lit(secondlease['claimed_at'])}::timestamptz RETURNING id;")
    check("current claimant can finalize exact returned lease", current == lease["id"])
    check("sent row is never reclaimed by explicit retry", claim(targetreq) == [])

    for targeted_first in [True, False]:
        rreq = request()
        rr = send(rreq)
        targeted = f"SELECT count(*) FROM fn_claim_message_push('{A}','{rreq}');"
        batch = "SELECT count(*) FROM claim_push_outbox_batch(100,5);"
        a, b = concurrency(targeted if targeted_first else batch, batch if targeted_first else targeted)
        check("targeted/global claim race " + ("targeted first" if targeted_first else "global first") + " owns one attempt",
              int(a.splitlines()[0]) + int(b) == 1 and
              q(f"SELECT attempts=1 AND status='processing' FROM push_outbox WHERE id='{rr['push_outbox_ids'][0]}';") == "t")
        q("UPDATE push_outbox SET status='sent',sent_at=now() WHERE status='processing';")

    for status in ["processing", "sent", "failed", "skipped"]:
        rreq = request()
        rr = send(rreq)
        q(f"UPDATE push_outbox SET status='{status}' WHERE id='{rr['push_outbox_ids'][0]}';")
        check("claim ignores terminal/already-owned " + status, claim(rreq) == [])
    for attempts, expected in [(4, 1), (5, 0)]:
        rreq = request()
        rr = send(rreq)
        q(f"UPDATE push_outbox SET attempts={attempts} WHERE id='{rr['push_outbox_ids'][0]}';")
        got = claim(rreq)
        check(f"claim honors five-attempt boundary from {attempts}", len(got) == expected)
    for age, expected in [("59 minutes 59 seconds", 1), ("1 hour 1 second", 0)]:
        rreq = request()
        rr = send(rreq)
        q(f"UPDATE push_outbox SET created_at=clock_timestamp()-interval '{age}' WHERE id='{rr['push_outbox_ids'][0]}';")
        check("claim honors one-hour delivery age at " + age, len(claim(rreq)) == expected)
    # Production only permits next_attempt_at on accounting events. Keep that
    # exact constraint; ordinary message intents are due immediately, and no
    # fabricated invalid delayed-message row is used to claim false coverage.
    rreq = request()
    rr = send(rreq)
    fail(f"UPDATE push_outbox SET next_attempt_at=now()+interval '1 minute' WHERE id='{rr['push_outbox_ids'][0]}';",
         "accounting_push_deferral_requires_typed_receipt", "real schema prevents invalid deferred ordinary-message states")
    check("due-now ordinary intent remains eligible", len(claim(rreq)) == 1)

    # Largest observed real human group was 68 participants on 2026-12-10.
    # Test that fanout under the same 8s budget, using all real delivery guards.
    large = uid(9001)
    q(f"INSERT INTO social_conversations(id,is_group) VALUES('{large}',true);"
      f"INSERT INTO social_conversation_participants(conversation_id,user_id) VALUES('{large}','{A}');")
    for n in range(9100, 9167):
        u = uid(n)
        q(f"INSERT INTO profiles VALUES('{u}','Fixture group participant',NULL); INSERT INTO auth.users VALUES('{u}');"
          f"INSERT INTO social_conversation_participants(conversation_id,user_id) VALUES('{large}','{u}');")
    large_req = request()
    start = time.monotonic()
    large_result = json.loads(q("SET statement_timeout='8s';" + sqlsend(large_req, conv=large)))
    duration = time.monotonic() - start
    check("largest observed 68-human group commits 67 canonical recipients within 8 seconds",
          len(large_result["push_outbox_ids"]) == 67 and counts(large_req)["pushes"] == 67 and duration < 8, f"{duration:.3f}s")
    print(f"FANOUT: 68 participants, 67 recipients, {duration:.3f}s wall time including psql", flush=True)

    for signature in ["fn_send_message_once(uuid,uuid,uuid,text,text,jsonb,text)", "fn_claim_message_push(uuid,uuid)"]:
        print("INSTALLED_BODY_MD5: " + signature + " " + q(f"SELECT md5(prosrc) FROM pg_proc WHERE oid='{signature}'::regprocedure;"), flush=True)
    print(f"MIGRATION_SHA256: {hashlib.sha256(SELF.read_bytes()).hexdigest()}", flush=True)
    print(f"PASS: {passed} native checks; no external delivery attempted", flush=True)
finally:
    if (cluster / "d").exists():
        subprocess.run(owner + [str(PG / "pg_ctl"), "-D", str(cluster / "d"), "-m", "immediate", "-w", "stop"],
                       capture_output=True, text=True, env=env, timeout=30)
    shutil.rmtree(cluster, ignore_errors=True)
