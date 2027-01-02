#!/usr/bin/env python3
"""A Backup copy is judged by the migrations it holds, never by a clock.

WHY (2026-11-08). Backup run 42519319251 restored its copy at 20:38:05Z.
Migration 20261108193515 (merged 20:36:58Z) was installed in production at
20:38:11Z, six seconds later, so the copy lacked it. The refresh-due decision
and the daily selector both asked "is the newest migration COMMIT older than
the restore?", which said yes, so both would have certified and selected the
stale copy. Run 42521781581 then exported while 20261108210509 installed
(21:38:56Z, inside its 21:37:58Z-21:42:51Z export) and lacked it as well; its
smarter_private.weekly_payout_next_round() differed from production's. A
commit time says when a file merged, not when production installed it.

THE CONTENTS SOURCE is the Backup export's own schema evidence (#10113,
server/standby/schema-evidence.py): production's installed migration set
(version, name) and the sha256 of each required function definition, captured
before and after pg_dump (drift refuses the export), bound to the dump's
sha256, compared against the restored copy's function bodies before the copy
is valid, and retained beside the certificate as schema-evidence.json. The
supported export carries no supabase_migrations schema, so the copy's set is
the set its dump was proved to be taken under; nothing here claims more.

This helper only CONSUMES that evidence:

  * refresh-due: the copy on the standby is due unless its evidence is bound
    to it and production's installed set and required definitions, read now,
    equal it. No evidence, or an unreadable production, is due.
  * the daily selector (judge): the certified copy's retained evidence must be
    bound to that copy, its set must EQUAL production's, its required
    definitions must equal production's, and it must hold every migration
    file the exact candidate adds (by version and name).
  * at cutover, after the break admits the release and before the engine
    lock, the host re-reads production's set through
    fn_ca_installed_migration_listing() and refuses if it no longer matches
    the set the certificate names (status). The current engine keeps running.

Timestamps are printed as diagnostics only.

  refresh-due --copy-evidence F --copy-evidence-sha S [--control C --wait N]
  certified-digest --evidence F --certificate C --sha S [--control C --with-engine]
                                       the set the certificate will name
  certified --sha S                    the set the target's certificate names
  status --env-file F --repo R --sha S --certified D [--control C]
                                       (default C: the generation's control-sha)
                                       exit 0 unchanged, 1 refused, 3 unknown
  candidate-ready --repo R --serving OLD --sha TARGET [--production F]
                                       all ordinary candidate migrations installed

THE COMPARABLE SET. A migration declaring "-- @install-window: daily-
maintenance" installs only inside the 04:00 break, after certification and
before cutover; its doors are re-read separately (engine-release-window-
doors.py). The certificate therefore names the copy's set less the exact
target's own window files, the cutover leaves the same versions out of
production's set, and everything else must be identical.

A FOREIGN MIGRATION IS NOT OURS (2026-11-24, O23). Club Arena and World Hub
(another repository) share one production database and one history table,
supabase_migrations.schema_migrations. During the nightly freeze a World Hub
lane installed 20261124052600, 20261124060500 and 20261124061800 (trivia).
Candidate d749a61e4c94 was certified at 06:29:38Z on a copy taken ~05:30Z;
the daily selector then refused it: "Backup copy lacks installed migration
20261124060500, 20261124061800" (Stage run 45330329311), and the 01:00 Chicago
cutover was lost. None of those versions is a file in Club Arena's
supabase/migrations tree. The engine serving right now already runs against
them, so refusing the candidate protected nothing: whatever they changed is
the database the current engine has and the candidate will have.

So a version that NO Club Arena tree in hand ships - neither the exact
target's nor the control commit's (main) - is left out of the comparable set
on BOTH sides (the copy's and production's), wherever the set is made: the
certificate's digest (certified-digest --sha --control), the selector (judge,
target and control), refresh-due (its --sha and --control; also the O16
mid-soak stale check) and the cutover re-read (status: --control, else the
control-sha manifest of the immutable control generation it runs from, which
engine-release-transaction.sh has already proved equals the request). A Club Arena file merged to main after the target
is in control's tree, so it is still compared and a copy lacking it is still
refused, exactly as before; only versions Club Arena never shipped drop out.
The rule is the version alone: a version a tree ships under a different name
still "differs"; window and SUPERSEDED versions are handled as before; the
'manual' row (training_api_indexes.sql) has no file and is not compared
either. What protects shared objects is unchanged: every required function
definition is still compared over all of the evidence, foreign or not.

FAIL SAFE (CLAUDE.md 10.86). Every tree asked for must be listed: a SHA that
is absent, not given (no --control), not 40 hex, or a tree that git cannot
list or that lists no migration file leaves NOTHING out, so an unreadable
tree never certifies more than before. The certificate names the set left
after its trees; a cutover host that reads fewer trees, or a larger control
tree whose extra versions production holds, sees a different digest and
refuses (the current engine keeps running).

AN ENGINE-INERT MIGRATION DOES NOT STALE A COPY (2026-11-26, O33). The
only candidate certified that day, 13bce958d4c3, was refused at the 13:00
Chicago selection: "Backup copy lacks installed migration 20261126011318,
20261126014018, 20261126014434, 20261126064723" (issue #11599). Those four
merged and installed at about 07:15 Chicago, after the copy was taken, and
each is nothing but BEGIN, SET LOCAL lock_timeout, one or two
public.fn_ca_horse_option_register(...) calls with literal arguments, and
COMMIT. A register call writes one row of public.ca_horse_option_whitelist.
No engine code reads that table; the engine's only runtime reads that reach it
(fn_ca_horse_option_switch_effective and fn_ca_horse_style_switch_effective,
through fn_ca_horse_option_switch_states) use only an option's KIND, which a
register call never changes for an option that already has a switch row (a
switch row requires the option registered first, and the whitelist guard keeps
a kind for ever). A copy lacking such a row certifies the same engine.

So a version whose ONE file in the control tree is engine-inert
(engine_inert(): every statement, after whole-line "--" comments and blank
lines are dropped, is exactly BEGIN;, COMMIT;, SET LOCAL lock_timeout = '<n>s';
or one SELECT of fn_ca_horse_option_register / _allow_shadow / _unlock with
literal arguments of fixed shapes, at least one call, BEGIN first and COMMIT
last), and which the exact target's tree does not ship, is
left out of the comparison on BOTH sides by the selector (judge) and
refresh-due, like a foreign version, and is reported as "left out as
engine-inert: <versions>". The certificate's digest is unchanged (the copy's
set). At cutover, status still accepts production's set when it equals that
digest, and otherwise accepts it only when removing some non-empty subset of
the inert versions production holds gives exactly that digest: production is
the certified copy plus inert versions and nothing else. At most
INERT_SUBSET_LIMIT (10) such versions are tried; with more, nothing is left
out anywhere (bounded_inert), so the selector never accepts a copy the cutover
cannot recognise. "Inert" means only versions the exact target does not ship:
the candidate's own files are still required by version and name. No control,
a tree git cannot list or a file it cannot read leaves nothing out as inert.
tests/an-engine-inert-migration-does-not-stale-a-certificate.law.test.ts
re-checks the premise (no engine reader of the whitelist) on every change.

THE SELECTOR AND THE CUTOVER ASK ONE QUESTION (January 1, 2027). The 10:00
Chicago cutover refused 95aa79098cf0 (run 53159134100) after the selector had
accepted it. Its certificate, written with the target's own tree, left out
20270101090559, which the copy held; the certificate half is fixed in
backup-step-helpers.py digest-control. The selector compared the copy's rows
with production's and never looked at the digest the cutover would be held to,
and the refusal named no migration. Now:
  * the selector and the readiness report ask cutover_answer(), the function
    status uses, about the digest the certificate names, and pass over a
    candidate it would refuse;
  * a refusal names the versions and their side (name_the_difference()). The
    names are found only after the verdict and never change it.

THE CERTIFICATE ALSO NAMES ITS ENGINE SET (2027-01-01, 4:00 PM). a0e7f6d730
was certified at 3:06 PM on a copy that held 10 of the 19 engine-inert
versions newer than it. The other 9 installed during the hour, two of them
numbered below ones the copy held, and the cutover, which has only a digest,
searched for the set to leave out: all of them, the newest, or any subset of
up to 10. None was right, so a good build could not be used. It no longer
searches. The certificate names a second digest, of the copy's comparable set
less its inert versions, and production less its own inert versions must give
the same. Each side reads inertness from the main it has: a file that is inert
to one and not to the other is in one digest only, so it refuses. A
certificate without the second digest is judged exactly as before.

Read-only: never writes the database, GitHub or the host.
"""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import Request, urlopen

sys.dont_write_bytecode = True

PROJECT_HOST = 'kuklfnapbkmacvwxktbh.supabase.co'
REPO_API = 'https://api.github.com/repos/Smarter-Software-PIQ/Smarter-Poker-Club-Arena'
CONTEXT = 'backup-engine/certified'
MIGRATIONS = 'supabase/migrations/'
WINDOW_ANNOTATION = r'^--[[:blank:]]*@install-window:[[:blank:]]*daily-maintenance[[:blank:]]*$'
SUPERSEDED_ANNOTATION = r'^--[[:blank:]]*SUPERSEDED BY[[:blank:]]+[0-9]{14}'
DIGEST = re.compile(r'[0-9a-f]{64}')
CERTIFIED = re.compile(r'(?:; engine ([0-9a-f]{32}))?; installed migrations ([0-9a-f]{64})$')
# What a certificate names: its installed set, and since 2027-01-01 also that
# set less its engine-inert versions (the first 32 digits of the digest: a
# commit status holds 140 characters).
NAMED = re.compile(r'([0-9a-f]{64})(?:\+([0-9a-f]{32}))?')
FILE = re.compile(r'(\d{14})_([A-Za-z0-9_.-]+)\.sql')
# Any file the history table could name (the CLI's version is the leading
# digits, so 001_club_arena_schema.sql is ours too): wider is stricter here.
TREE_FILE = re.compile(r'(\d+)_[^/]*\.sql')
RECORDINGS = 'scripts/ci/recorded-migrations.manifest.json'
READY, REFUSED, UNKNOWN = 0, 1, 3

# ---- AN ENGINE-INERT MIGRATION (O33) ----
# Literal shapes only: an option name, a migration name; neither can hold a
# quote, a semicolon, a space or an expression.
_OPTION = r"'[A-Za-z][A-Za-z0-9]{0,62}'"
_MIGRATION = r"'[0-9]{14}_[a-z0-9]+(?:_[a-z0-9]+)*'"
INERT_CALLS = (
    re.compile(r"SELECT public\.fn_ca_horse_option_register\(" + _OPTION + r", '(?:plain|style)', (?:true|false), "
               r"'(?:none|on_shadow|shadow)', " + _MIGRATION + r"\);"),
    re.compile(r"SELECT public\.fn_ca_horse_option_allow_shadow\(" + _OPTION + r", '(?:on_shadow|shadow)', "
               + _MIGRATION + r"\);"),
    re.compile(r"SELECT public\.fn_ca_horse_option_unlock\(" + _OPTION + r", ARRAY\[" + _MIGRATION
               + r"(?:, " + _MIGRATION + r")*\], " + _MIGRATION + r"\);"),
    re.compile(r"SELECT public\.fn_ca_horse_option_unregister\(" + _OPTION + r", " + _MIGRATION + r"\);"),
)
INERT_FRAME = (re.compile(r'BEGIN;'), re.compile(r"SET LOCAL lock_timeout = '[0-9]{1,3}s';"), re.compile(r'COMMIT;'))
# Narrows the files engine_inert() reads; a file without one of these names cannot be inert.
# POSIX ERE (git grep -E): use plain (...) groups, never (?:...).
INERT_HINT = (
    r'fn_ca_horse_option_(register|allow_shadow|unlock|unregister)\('
    r'|public\.(training_|social_|ui_|cosmetic_|analytics_|club_announcements\b)'
    r'|(public|smarter_private)\.(commander_home_|home_game_|fn_home_game_|fn_enforce_home_game_|trg_home_game_|hg_'
    r'|referrals?\b|referral_|fn_referral_|fn_ca_referral_|fn_claim_referral_|fn_settle_signup_referral|fn_club_invite_|club_invite_|signup_record_referrer'
    r'|fn_ca_promo_emit_|fn_ca_promo_integrity_release_notice|fn_ca_promo_notice_|fn_ca_promo_refund_notice|fn_ca_promo_send_expiry_reminders|promo_notice_|promo_copy_'
    r'|fn_sp_daily_|sp_daily_|daily_digest_|daily_metrics_|vip_signup_promo_|vip_renewal'
    r'|fn_ui_|downline_lobby_messages|fn_(get|set)_downline_lobby_message|fn_sp_digest_promo_chips'
    r'|hub_|poker_news|daily_mission|user_mission|achievement_|store_|support_|help_|feedback_|faq_|banner_|newsletter_|onboarding_|marketing_|campaign_|reliability_alert_classes\b|ca_player_stats_overview|fn_cashier_history_search_summary|fn_ca_mint_overview|fn_vip_funnel_report|vip_week_offers|fn_vip_week_offer_|fn_vip_free_month_end'
    r'|fn_list_my_post_targets|fn_my_club_welcome_messages|bus_event_log|fn_prune_bus_event_log|fn_ca_merged_migration_install_watch|ca_migration_hold_clears_at|fn_ca_cutover_readiness_watch|fn_ca_cron_result_is_a_finding)'
)

# ---- STRICTLY NON-ENGINE TABLE MIGRATIONS (Wave B-2, fail-closed) ----
# Verified non-engine public tables/views (zero engine readers in server/src/,
# pinned by tests/cutover-release-controls-hardening.law.test.ts).
_NON_ENGINE_TABLE = r'(?:training_[a-z][a-z0-9_]*|social_[a-z][a-z0-9_]*|ui_[a-z][a-z0-9_]*|cosmetic_[a-z][a-z0-9_]*|analytics_[a-z][a-z0-9_]*|club_announcements)'
_NON_ENGINE_TABLE_RE = re.compile(r'^' + _NON_ENGINE_TABLE + r'$')
_ENGINE_DOMAIN_TOKEN_RE = re.compile(
    r'(?:^|_)(?:hands?|tables?|tournaments?|chips?|wallets?|escrows?|ledgers?|seats?|'
    r'horses?|rakes?|settlements?|diamonds?|unions?|lightning|bbj|blinds?|pots?|'
    r'cashouts?|payouts?|buyins?|rebuys?|addons?|maintenance|releases?)(?:_|$)',
    re.IGNORECASE,
)
_FORBIDDEN_SQL_RE = re.compile(
    r'(?:^DO\b|\bDO\s+(?:LANGUAGE\b|__STR__))'
    r'|\b(?:FUNCTION|PROCEDURE|TRIGGER|RULE|EXTENSION|PUBLICATION|SUBSCRIPTION|'
    r'DROP|TRUNCATE|GRANT|REVOKE|COPY|EXECUTE|PREPARE|DEALLOCATE|LISTEN|NOTIFY|'
    r'UNLISTEN|LOCK|VACUUM|REINDEX|CLUSTER|PERFORM|CALL|'
    r'RENAME|INHERIT|INHERITS|LIKE|ATTACH|DETACH|PARTITION)\b'
    r'|\bALTER\s+(?:SYSTEM|DATABASE|ROLE|USER|SCHEMA|DEFAULT\s+PRIVILEGES)\b'
    r'|\bCREATE\s+(?:ROLE|USER|SCHEMA|TYPE|DOMAIN|SEQUENCE|OPERATOR|AGGREGATE|CAST|FOREIGN)\b'
    r'|\bSET\s+(?:ROLE|SESSION|SEARCH_PATH|SCHEMA)\b'
    r'|\bSECURITY\s+DEFINER\b',
    re.IGNORECASE,
)
_NON_ENGINE_STMT_PATTERNS = (
    re.compile(r'^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?public\.(' + _NON_ENGINE_TABLE + r')\s*\(', re.IGNORECASE),
    re.compile(r'^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?public\.(' + _NON_ENGINE_TABLE + r')\s+', re.IGNORECASE),
    re.compile(
        r'^CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?'
        r'[a-z_][a-z0-9_]*\s+ON\s+public\.(' + _NON_ENGINE_TABLE + r')\b',
        re.IGNORECASE,
    ),
    re.compile(
        r'^CREATE\s+(?:OR\s+REPLACE\s+)?VIEW\s+public\.(' + _NON_ENGINE_TABLE + r')\s+AS\s+SELECT\b',
        re.IGNORECASE,
    ),
    re.compile(
        r'^CREATE\s+POLICY\s+[a-z_][a-z0-9_]*\s+ON\s+public\.(' + _NON_ENGINE_TABLE + r')\b',
        re.IGNORECASE,
    ),
    re.compile(
        r'^COMMENT\s+ON\s+(?:TABLE|VIEW|INDEX)\s+public\.(' + _NON_ENGINE_TABLE + r')\s+IS\s+__STR__$',
        re.IGNORECASE,
    ),
    re.compile(
        r'^COMMENT\s+ON\s+COLUMN\s+public\.(' + _NON_ENGINE_TABLE + r')\.[a-z_][a-z0-9_]*\s+IS\s+__STR__$',
        re.IGNORECASE,
    ),
    re.compile(r'^INSERT\s+INTO\s+public\.(' + _NON_ENGINE_TABLE + r')\b', re.IGNORECASE),
    re.compile(r'^UPDATE\s+public\.(' + _NON_ENGINE_TABLE + r')\s+SET\b', re.IGNORECASE),
    re.compile(r'^DELETE\s+FROM\s+public\.(' + _NON_ENGINE_TABLE + r')\b', re.IGNORECASE),
)
_QUALIFIED_REF_RE = re.compile(r'\b([a-zA-Z_][a-zA-Z0-9_]*)\.([a-zA-Z_][a-zA-Z0-9_]*)\b')
_TABLE_CLAUSE_RE = re.compile(r'\b(?:FROM|JOIN|REFERENCES|INTO)\s+([a-zA-Z_][a-zA-Z0-9_.]*)', re.IGNORECASE)
_PAREN_TABLE_CLAUSE_RE = re.compile(r'\b(?:FROM|JOIN|REFERENCES|INTO)\s*\(', re.IGNORECASE)
_FROM_KW_RE = re.compile(r'\bFROM\b', re.IGNORECASE)
_FROM_END_RE = re.compile(
    r'\)|\b(?:WHERE|GROUP|HAVING|ORDER|LIMIT|OFFSET|FETCH|UNION|INTERSECT|EXCEPT|'
    r'RETURNING|WINDOW|FOR|ON|JOIN|INNER|LEFT|RIGHT|FULL|CROSS|NATURAL|SET|VALUES)\b',
    re.IGNORECASE,
)
_USING_RE = re.compile(r'\bUSING\b', re.IGNORECASE)
_POLICY_USING_RE = re.compile(r'\bUSING\s*\(', re.IGNORECASE)
_INDEX_USING_RE = re.compile(r'\bUSING\s+(?:btree|gin|gist|hash|brin|spgist)\s*\(', re.IGNORECASE)
_CALL_RE = re.compile(r'(?:\b([a-zA-Z_][a-zA-Z0-9_]*)\s*\.\s*)?\b([a-zA-Z_][a-zA-Z0-9_]*)\s*\(')
_STRUCTURAL_TABLE_CALL_PREFIX_RE = re.compile(
    r'(?:^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?'
    r'|^INSERT\s+INTO\s+'
    r'|^CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?[a-z_][a-z0-9_]*\s+ON\s+'
    r'|\bREFERENCES\s+)$',
    re.IGNORECASE,
)
_ALLOWED_UNQUALIFIED_PARENS = frozenset({
    # SQL clause / DDL / DML grammar keywords that may legally precede '('
    'values', 'key', 'unique', 'check', 'using', 'conflict', 'where',
    'and', 'or', 'not', 'in', 'exists', 'any', 'all', 'some', 'filter',
    'over', 'when', 'then', 'else', 'case', 'as', 'default', 'include',
    'with', 'set', 'select', 'distinct', 'returning', 'having', 'on',
    'between', 'btree', 'gin', 'gist', 'hash', 'brin', 'spgist',
    # Parameterized SQL data types
    'varchar', 'character', 'varying', 'char', 'bpchar', 'numeric',
    'decimal', 'timestamp', 'timestamptz', 'time', 'timetz', 'interval',
    'bit', 'varbit', 'float', 'vector',
    # Pure built-in SQL / PostgreSQL functions (zero admin, I/O, lock, or state side effects)
    'now', 'current_timestamp', 'clock_timestamp', 'statement_timestamp',
    'transaction_timestamp', 'gen_random_uuid', 'uuid_generate_v4',
    'timezone', 'date_trunc', 'date_part', 'extract', 'make_date',
    'make_timestamp', 'make_timestamptz', 'make_interval', 'to_timestamp', 'age',
    'coalesce', 'nullif', 'greatest', 'least', 'cast', 'to_char',
    'to_number', 'to_date',
    'lower', 'upper', 'initcap', 'trim', 'btrim', 'ltrim', 'rtrim',
    'length', 'char_length', 'character_length', 'octet_length', 'bit_length',
    'substr', 'substring', 'left', 'right', 'concat', 'concat_ws',
    'replace', 'translate', 'split_part', 'strpos', 'position', 'overlay',
    'lpad', 'rpad', 'repeat', 'reverse', 'md5', 'encode', 'decode', 'format',
    'regexp_replace', 'regexp_match', 'regexp_matches',
    'to_tsvector', 'to_tsquery', 'plainto_tsquery', 'websearch_to_tsquery', 'ts_rank',
    'abs', 'ceil', 'ceiling', 'floor', 'round', 'trunc', 'mod', 'power',
    'sqrt', 'sign', 'ln', 'log', 'exp', 'div', 'width_bucket',
    'json_build_object', 'jsonb_build_object', 'json_build_array',
    'jsonb_build_array', 'json_object', 'jsonb_object', 'json_typeof',
    'jsonb_typeof', 'json_array_length', 'jsonb_array_length', 'jsonb_set',
    'jsonb_strip_nulls', 'to_json', 'to_jsonb', 'jsonb_extract_path',
    'jsonb_extract_path_text', 'json_extract_path', 'json_extract_path_text',
    'jsonb_object_keys', 'json_object_keys', 'jsonb_array_elements',
    'jsonb_array_elements_text',
    'array_length', 'array_dims', 'array_lower', 'array_upper',
    'array_position', 'array_positions', 'array_append', 'array_prepend',
    'array_cat', 'array_remove', 'array_replace', 'array_to_string',
    'string_to_array', 'cardinality', 'unnest',
    'count', 'sum', 'avg', 'min', 'max', 'bool_and', 'bool_or', 'every',
    'array_agg', 'string_agg', 'json_agg', 'jsonb_agg', 'json_object_agg',
    'jsonb_object_agg', 'row_number', 'rank', 'dense_rank', 'lag', 'lead',
    'first_value', 'last_value',
})
_LOCK_TIMEOUT_RE = re.compile(r"^SET\s+LOCAL\s+lock_timeout\s*=\s*'[0-9]{1,3}s'$", re.IGNORECASE)


def _strip_sql_and_split(text):
    """Strip -- line comments, mask single-quoted strings as __STR__, and split
    into (raw_stmt, masked_stmt) pairs on top-level semicolons. Returns None on
    any block comment, dollar-quote, double-quoted identifier, escape-string
    literal (E'...' / U&'...' / backslash in string), unterminated string, or
    trailing junk."""
    if '/*' in text or '*/' in text or '$' in text or '"' in text:
        return None
    raw_buf = []
    masked_buf = []
    stmts = []
    in_str = False
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        if in_str:
            if ch == '\\':
                return None
            raw_buf.append(ch)
            if ch == "'":
                if i + 1 < n and text[i + 1] == "'":
                    raw_buf.append("'")
                    i += 2
                    continue
                in_str = False
            i += 1
            continue
        if ch == '-' and i + 1 < n and text[i + 1] == '-':
            while i < n and text[i] != '\n':
                i += 1
            continue
        if ch == "'":
            # Reject prefixed/escape string literals (E'...', e'...', U&'...', etc.)
            # where an identifier character or '&' directly precedes an opening quote.
            if i > 0 and (text[i - 1].isalnum() or text[i - 1] in '_&'):
                return None
            in_str = True
            raw_buf.append(ch)
            masked_buf.append('__STR__')
            i += 1
            continue
        if ch == ';':
            raw_s = ''.join(raw_buf).strip()
            masked_s = ' '.join(''.join(masked_buf).split())
            raw_buf.clear()
            masked_buf.clear()
            if not masked_s:
                return None
            stmts.append((raw_s, masked_s))
            i += 1
            continue
        raw_buf.append(ch)
        masked_buf.append(ch)
        i += 1
    if in_str or ''.join(masked_buf).strip():
        return None
    return stmts


def _calls_are_allowlisted(masked_s):
    """Every `ident(` or `schema.ident(` occurrence must be either a structural
    table-column-list position, an allowlisted auth.* helper, an allowlisted SQL
    keyword/parameterized type, or a pure built-in SQL/Postgres function."""
    for m in _CALL_RE.finditer(masked_s):
        schema = m.group(1).lower() if m.group(1) else None
        name = m.group(2).lower()
        prefix = masked_s[:m.start()]
        if schema == 'auth':
            if name in ('uid', 'role', 'jwt'):
                continue
            if name == 'users' and re.search(r'\bREFERENCES\s+$', prefix, re.IGNORECASE):
                continue
            return False
        if schema == 'public':
            if (
                _NON_ENGINE_TABLE_RE.fullmatch(name)
                and not _ENGINE_DOMAIN_TOKEN_RE.search(name)
                and _STRUCTURAL_TABLE_CALL_PREFIX_RE.search(prefix)
            ):
                continue
            return False
        if schema is not None:
            return False
        if name not in _ALLOWED_UNQUALIFIED_PARENS:
            return False
    return True


def _is_horse_option_register_inert(text):
    """O33: horse-option register/allow_shadow/unlock literal-only migrations."""
    lines = []
    for raw in text.split('\n'):
        line = raw.strip()
        if not line or line.startswith('--'):
            continue
        lines.append(line)
    if len(lines) < 3 or lines[0] != 'BEGIN;' or lines[-1] != 'COMMIT;':
        return False
    calls = 0
    for line in lines[1:-1]:
        if any(p.fullmatch(line) for p in INERT_CALLS):
            calls += 1
        elif not INERT_FRAME[1].fullmatch(line):
            return False
    return calls > 0


def _is_non_engine_table_inert(text):
    """Fail-closed verifier for strictly non-engine public table/view/index/policy
    migrations. Returns True ONLY when EVERY statement targets a verified
    non-engine allowlisted table/view, contains zero forbidden DDL/functions/
    triggers/DO-blocks, and makes zero references to any engine or unknown table."""
    if re.search(r'^--\s*(?:@install-window:|SUPERSEDED BY\b)', text, re.MULTILINE | re.IGNORECASE):
        return False
    stmts = _strip_sql_and_split(text)
    if not stmts:
        return False
    # Optional BEGIN ... COMMIT frame must be balanced if present.
    body = list(stmts)
    has_begin = body[0][1].upper() == 'BEGIN'
    has_commit = body[-1][1].upper() == 'COMMIT'
    if has_begin != has_commit:
        return False
    if has_begin:
        body = body[1:-1]
    if not body:
        return False

    non_frame = 0
    for raw_s, masked_s in body:
        upper = masked_s.upper()
        if upper in ('BEGIN', 'COMMIT'):
            return False
        if _LOCK_TIMEOUT_RE.fullmatch(' '.join(raw_s.split())):
            continue
        if _FORBIDDEN_SQL_RE.search(masked_s):
            return False
        # USING is permitted ONLY in CREATE POLICY ... USING (...) and
        # CREATE [UNIQUE] INDEX ... USING (btree|gin|gist|hash|brin|spgist) (...).
        if _USING_RE.search(masked_s):
            if len(_USING_RE.findall(masked_s)) != 1:
                return False
            if upper.startswith('CREATE POLICY '):
                if not _POLICY_USING_RE.search(masked_s):
                    return False
            elif upper.startswith('CREATE INDEX ') or upper.startswith('CREATE UNIQUE INDEX '):
                if not _INDEX_USING_RE.search(masked_s):
                    return False
            else:
                return False
        # Reject parenthesized FROM/JOIN/REFERENCES/INTO and comma-separated FROM lists.
        if _PAREN_TABLE_CLAUSE_RE.search(masked_s):
            return False
        for fm in _FROM_KW_RE.finditer(masked_s):
            tail = masked_s[fm.end():]
            end = _FROM_END_RE.search(tail)
            seg = tail[:end.start()] if end else tail
            if ',' in seg:
                return False
        # Strict allowlist for every ident( / schema.ident( call or parameterized type.
        if not _calls_are_allowlisted(masked_s):
            return False
        matched_table = None
        for pat in _NON_ENGINE_STMT_PATTERNS:
            m = pat.match(masked_s)
            if m:
                matched_table = m.group(1)
                break
        if not matched_table or not _NON_ENGINE_TABLE_RE.fullmatch(matched_table):
            return False
        if _ENGINE_DOMAIN_TOKEN_RE.search(matched_table):
            return False
        # CREATE POLICY must never embed a subquery (FROM/JOIN or parenthesized SELECT).
        if upper.startswith('CREATE POLICY ') and re.search(r'\b(?:FROM|JOIN)\b|\(\s*SELECT\b', masked_s, re.IGNORECASE):
            return False
        # Every schema-qualified reference must be public.<allowed_non_engine>,
        # auth.users (FK), auth.uid/role/jwt, or <allowed_non_engine>.<col>.
        for schema, obj in _QUALIFIED_REF_RE.findall(masked_s):
            s_low, o_low = schema.lower(), obj.lower()
            if s_low == 'public':
                if not _NON_ENGINE_TABLE_RE.fullmatch(o_low) or _ENGINE_DOMAIN_TOKEN_RE.search(o_low):
                    return False
            elif s_low == 'auth':
                if o_low not in ('users', 'uid', 'role', 'jwt'):
                    return False
            elif _NON_ENGINE_TABLE_RE.fullmatch(s_low) and not _ENGINE_DOMAIN_TOKEN_RE.search(s_low):
                # Column qualifier on an allowlisted table (e.g. COMMENT ON COLUMN public.t.c)
                continue
            else:
                return False
        # Every FROM/JOIN/REFERENCES/INTO target must be explicitly public.<allowed> or auth.users.
        for target in _TABLE_CLAUSE_RE.findall(masked_s):
            t_low = target.lower()
            if t_low == 'auth.users':
                continue
            if not t_low.startswith('public.'):
                return False
            tbl = t_low[len('public.'):]
            if not _NON_ENGINE_TABLE_RE.fullmatch(tbl) or _ENGINE_DOMAIN_TOKEN_RE.search(tbl):
                return False
        non_frame += 1
    return non_frame > 0


# ---- VERIFIED NON-ENGINE APPLICATION DOMAINS (2026-12-22, owner direction) ----
# Mirrors scripts/ci/non-engine-migration.mjs (pinned by
# tests/non-engine-migrations-skip-engine-cutover-wait.law.test.ts).
_NON_ENGINE_DOMAIN_PATTERNS = (
    re.compile(r'^commander_home_[a-z0-9_]+$'),
    re.compile(r'^home_game_[a-z0-9_]+$'),
    re.compile(r'^fn_home_game_[a-z0-9_]+$'),
    re.compile(r'^fn_enforce_home_game_[a-z0-9_]+$'),
    re.compile(r'^trg_home_game_[a-z0-9_]+$'),
    re.compile(r'^hg_[a-z0-9_]+$'),
    re.compile(r'^referrals?$'),
    re.compile(r'^referral_[a-z0-9_]+$'),
    re.compile(r'^fn_referral_[a-z0-9_]+$'),
    re.compile(r'^fn_ca_referral_[a-z0-9_]+$'),
    re.compile(r'^fn_claim_referral_[a-z0-9_]+$'),
    re.compile(r'^fn_settle_signup_referral$'),
    re.compile(r'^fn_club_invite_[a-z0-9_]+$'),
    re.compile(r'^club_invite_[a-z0-9_]+$'),
    re.compile(r'^signup_record_referrer$'),
    re.compile(r'^fn_ca_promo_emit_[a-z0-9_]*notice[a-z0-9_]*$'),
    re.compile(r'^fn_ca_promo_integrity_release_notice$'),
    re.compile(r'^fn_ca_promo_notice_[a-z0-9_]+$'),
    re.compile(r'^fn_ca_promo_refund_notice[a-z0-9_]*$'),
    re.compile(r'^fn_ca_promo_send_expiry_reminders$'),
    re.compile(r'^promo_notice_[a-z0-9_]+$'),
    re.compile(r'^promo_copy_[a-z0-9_]+$'),
    re.compile(r'^fn_sp_daily_[a-z0-9_]+$'),
    re.compile(r'^sp_daily_[a-z0-9_]+$'),
    re.compile(r'^daily_digest_[a-z0-9_]+$'),
    re.compile(r'^daily_metrics_[a-z0-9_]+$'),
    re.compile(r'^vip_signup_promo_[a-z0-9_]+$'),
    re.compile(r'^vip_renewal[a-z0-9_]*$'),
    re.compile(r'^hub_[a-z0-9_]+$'),
    re.compile(r'^poker_news[a-z0-9_]*$'),
    re.compile(r'^daily_mission[a-z0-9_]*$'),
    re.compile(r'^user_mission[a-z0-9_]*$'),
    re.compile(r'^achievement_[a-z0-9_]+$'),
    re.compile(r'^store_[a-z0-9_]+$'),
    re.compile(r'^support_[a-z0-9_]+$'),
    re.compile(r'^help_[a-z0-9_]+$'),
    re.compile(r'^feedback_[a-z0-9_]+$'),
    re.compile(r'^faq_[a-z0-9_]+$'),
    re.compile(r'^banner_[a-z0-9_]+$'),
    re.compile(r'^newsletter_[a-z0-9_]+$'),
    re.compile(r'^onboarding_[a-z0-9_]+$'),
    re.compile(r'^marketing_[a-z0-9_]+$'),
    re.compile(r'^campaign_[a-z0-9_]+$'),
    re.compile(r'^fn_ui_[a-z][a-z0-9_]*$'),
    re.compile(r'^downline_lobby_messages$'),
    re.compile(r'^fn_(?:get|set)_downline_lobby_message$'),
    re.compile(r'^reliability_alert_classes$'),
    # Reports, offer cards and watch jobs: see non-engine-migration.mjs.
    re.compile(r'^ca_player_stats_overview[a-z0-9_]*$'),
    re.compile(r'^fn_cashier_history_search_summary$'),
    re.compile(r'^fn_ca_mint_overview$'),
    re.compile(r'^fn_vip_funnel_report$'),
    re.compile(r'^vip_week_offers$'),
    re.compile(r'^fn_vip_week_offer_(?:due|show)$'),
    re.compile(r'^fn_vip_free_month_end$'),
    re.compile(r'^fn_list_my_post_targets$'),
    re.compile(r'^fn_my_club_welcome_messages$'),
    re.compile(r'^bus_event_log$'),
    re.compile(r'^fn_prune_bus_event_log$'),
    re.compile(r'^fn_ca_merged_migration_install_watch$'),
    re.compile(r'^ca_migration_hold_clears_at$'),
    re.compile(r'^fn_ca_cutover_readiness_watch$'),
    re.compile(r'^fn_ca_cron_result_is_a_finding$'),
)
_DOMAIN_ENGINE_DENY_RE = re.compile(
    r'(?:^|_)(?:hands?|tables?|tournaments?|chips?|wallets?|escrows?|ledgers?|seats?|'
    r'horses?|rakes?|rakebacks?|diamonds?|unions?|lightning|bbj|blinds?|pots?|cashouts?|'
    r'payouts?|buyins?|rebuys?|addons?|maintenance|engine_releases?|release_control|clubs|'
    r'club_members|profiles?|notifications?|engine|anti_cheat|daemon_state|'
    r'settlement_idempotency|cash_games?|cash_seats?|cash_players?|spin_|gto_)(?:_|$)',
    re.IGNORECASE,
)
_DOMAIN_GLOBAL_FORBIDDEN_RE = re.compile(
    r'\b(?:EVENT\s+TRIGGER|ALTER\s+(?:SYSTEM|DATABASE|ROLE|USER)|'
    r'CREATE\s+(?:ROLE|USER|EXTENSION|PUBLICATION|SUBSCRIPTION)|'
    r'DROP\s+(?:EXTENSION|PUBLICATION|SUBSCRIPTION)|'
    r'ALTER\s+(?:EXTENSION|PUBLICATION|SUBSCRIPTION)|'
    r'supabase_migrations|engine_maintenance_|maintenance_breaks|'
    r'fn_ca_break_window_|fn_ca_release_freeze_|fn_ca_installed_migration_|'
    r'fn_engine_recovery_|fn_ca_guarantee_funding|fn_ca_guarantee_house_supplements|'
    r'fn_ca_fund_union_guarantee_promo_locked|fn_tournament_late_registration_open|'
    r'fn_register_horse_for_tournament|weekly_payout_next_round|'
    r'pg_terminate_backend|pg_cancel_backend|pg_sleep|credit_chips|settle_hand|settle_tournament)\b',
    re.IGNORECASE,
)
_DOMAIN_TARGET_PATTERNS = (
    re.compile(r'^CREATE\s+(?:OR\s+REPLACE\s+)?(?:TEMP\s+|TEMPORARY\s+)?(?:UNLOGGED\s+)?(?:MATERIALIZED\s+)?(?:TABLE|VIEW)\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z0-9_."]+)', re.IGNORECASE),
    re.compile(r'^ALTER\s+(?:MATERIALIZED\s+)?(?:TABLE|VIEW)\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?([a-zA-Z0-9_."]+)', re.IGNORECASE),
    re.compile(r'^DROP\s+(?:MATERIALIZED\s+)?(?:TABLE|VIEW)\s+(?:IF\s+EXISTS\s+)?([a-zA-Z0-9_."]+)', re.IGNORECASE),
    re.compile(r'^CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(?:[a-zA-Z0-9_."]+\s+)?ON\s+(?:ONLY\s+)?([a-zA-Z0-9_."]+)', re.IGNORECASE),
    re.compile(r'^CREATE\s+(?:OR\s+REPLACE\s+)?(?:CONSTRAINT\s+)?TRIGGER\s+[a-zA-Z0-9_."]+\s+[\s\S]*?\bON\s+([a-zA-Z0-9_."]+)', re.IGNORECASE),
    re.compile(r'^DROP\s+TRIGGER\s+(?:IF\s+EXISTS\s+)?[a-zA-Z0-9_."]+\s+ON\s+([a-zA-Z0-9_."]+)', re.IGNORECASE),
    re.compile(r'^(?:CREATE|ALTER|DROP)\s+POLICY\s+(?:IF\s+EXISTS\s+)?[a-zA-Z0-9_."]+\s+ON\s+([a-zA-Z0-9_."]+)', re.IGNORECASE),
    re.compile(r'^CREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE)\s+([a-zA-Z0-9_."]+)\s*\(', re.IGNORECASE),
    re.compile(r'^(?:ALTER|DROP)\s+(?:FUNCTION|PROCEDURE)\s+(?:IF\s+EXISTS\s+)?([a-zA-Z0-9_."]+)\s*\(', re.IGNORECASE),
    re.compile(r'^INSERT\s+INTO\s+([a-zA-Z0-9_."]+)', re.IGNORECASE),
    re.compile(r'^UPDATE\s+(?:ONLY\s+)?([a-zA-Z0-9_."]+)', re.IGNORECASE),
    re.compile(r'^DELETE\s+FROM\s+(?:ONLY\s+)?([a-zA-Z0-9_."]+)', re.IGNORECASE),
    re.compile(r'^COMMENT\s+ON\s+(?:TABLE|VIEW|INDEX|FUNCTION|TRIGGER)\s+([a-zA-Z0-9_."]+)', re.IGNORECASE),
    re.compile(r'^COMMENT\s+ON\s+COLUMN\s+([a-zA-Z0-9_."]+)\.[a-zA-Z0-9_"]+', re.IGNORECASE),
    re.compile(r'^(?:GRANT|REVOKE)\s+[\s\S]*?\bON\s+(?:FUNCTION|PROCEDURE|TABLE)?\s*([a-zA-Z0-9_."]+)', re.IGNORECASE),
)
_DOMAIN_FRAME_RE = re.compile(
    r'^(?:BEGIN|COMMIT|START\s+TRANSACTION|SET\s+LOCAL\s+lock_timeout\s*=|'
    r'SET\s+LOCAL\s+statement_timeout\s*=|DO\s+(?:LANGUAGE\s+\S+\s+)?__DOLLAR__|DO\s+__STR__)',
    re.IGNORECASE,
)
_DOMAIN_STRUCTURAL_DENY_RE = re.compile(
    r'\b(?:SET\s+SCHEMA|INHERITS?|ATTACH\s+PARTITION|DETACH\s+PARTITION)\b', re.IGNORECASE
)
_DOLLAR_TAG_RE = re.compile(r'\$([A-Za-z_][A-Za-z0-9_]*)?\$')
_PG_GET_FUNCDEF_RE = re.compile(
    r"pg_get_functiondef\(\s*'([a-zA-Z0-9_.\"]+)\s*\([^']*'\s*::regprocedure\s*\)",
    re.IGNORECASE,
)


def _non_engine_function_patch_targets(text):
    if not re.search(r'\bpg_temp\.replace_once\b', text, re.IGNORECASE):
        return 0
    count = 0
    for m in _PG_GET_FUNCDEF_RE.finditer(text):
        clean = m.group(1).replace('"', '').strip().lower()
        parts = clean.split('.')
        if len(parts) == 1:
            schema, name = 'public', parts[0]
        elif len(parts) == 2:
            schema, name = parts[0], parts[1]
        else:
            return -1
        if schema not in ('public', 'smarter_private'):
            return -1
        if _DOMAIN_ENGINE_DENY_RE.search(name):
            return -1
        if not any(p.match(name) for p in _NON_ENGINE_DOMAIN_PATTERNS):
            return -1
        count += 1
    return count


def _strip_bodies_and_split_top_level(text):
    stmts = []
    buf = []
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        if ch == '-' and i + 1 < n and text[i + 1] == '-':
            while i < n and text[i] != '\n':
                i += 1
            buf.append(' ')
            continue
        if ch == '/' and i + 1 < n and text[i + 1] == '*':
            end = text.find('*/', i + 2)
            if end < 0:
                return None
            i = end + 2
            buf.append(' ')
            continue
        if ch == "'":
            i += 1
            while i < n:
                if text[i] == "'":
                    if i + 1 < n and text[i + 1] == "'":
                        i += 2
                        continue
                    i += 1
                    break
                i += 1
            buf.append(' __STR__ ')
            continue
        if ch == '$':
            m = _DOLLAR_TAG_RE.match(text, i)
            if m:
                tag = m.group(0)
                end = text.find(tag, i + len(tag))
                if end < 0:
                    return None
                i = end + len(tag)
                buf.append(' __DOLLAR__ ')
                continue
        if ch == ';':
            s = ' '.join(''.join(buf).split())
            buf.clear()
            if s:
                stmts.append(s)
            i += 1
            continue
        buf.append(ch)
        i += 1
    tail = ' '.join(''.join(buf).split())
    if tail:
        stmts.append(tail)
    return stmts


def _is_non_engine_domain_inert(text):
    """True only when every top-level DDL/DML target in `text` belongs to a
    verified non-engine application domain (Home Games, Referrals, Promo
    Notices, Daily Digest, Hub UI, etc.) with zero engine references."""
    if re.search(r'^--\s*(?:@install-window:|SUPERSEDED BY\b)', text, re.MULTILINE | re.IGNORECASE):
        return False
    if _DOMAIN_GLOBAL_FORBIDDEN_RE.search(text):
        return False
    if re.search(r'\bfn_ui_', text, re.I) and re.search(r'\b(?:insert|update|delete|merge|truncate|alter|drop|execute(?!\s+on)|call|perform|copy|trigger)\b|\b(?:public|smarter_private)\s*\.\s*"?(?!fn_ui_)[a-z_]', text, re.I):
        return False
    stmts = _strip_bodies_and_split_top_level(text)
    if not stmts:
        return False
    targets = 0
    saw_pg_temp = False
    for stmt in stmts:
        if _DOMAIN_FRAME_RE.match(stmt):
            continue
        if _DOMAIN_STRUCTURAL_DENY_RE.search(stmt):
            return False
        matched = None
        for pat in _DOMAIN_TARGET_PATTERNS:
            m = pat.match(stmt)
            if m:
                matched = m.group(1)
                break
        if not matched:
            return False
        clean = matched.replace('"', '').strip().lower()
        parts = clean.split('.')
        if len(parts) == 1:
            schema, name = 'public', parts[0]
        elif len(parts) == 2:
            schema, name = parts[0], parts[1]
        else:
            return False
        if schema == 'pg_temp':
            saw_pg_temp = True
            continue
        if schema not in ('public', 'smarter_private'):
            return False
        if _DOMAIN_ENGINE_DENY_RE.search(name):
            return False
        if not any(p.match(name) for p in _NON_ENGINE_DOMAIN_PATTERNS):
            return False
        targets += 1
    if targets == 0 and saw_pg_temp:
        patch_count = _non_engine_function_patch_targets(text)
        if patch_count > 0:
            targets += patch_count
    if not targets and not saw_pg_temp and _is_report_rewrite(text):
        return True
    return targets > 0


def _is_report_rewrite(text):
    body = re.sub(r'--[^\n]*', '', text)
    reads = list(_PG_GET_FUNCDEF_RE.finditer(body))
    if len(reads) < 2 or any(m.group(1) != 'public.fn_sp_digest_promo_chips' for m in reads):
        return False
    if re.search(r'\b(?:insert|delete|update|merge|truncate|alter|drop|create|grant|revoke|copy|call|perform\s+(?!set_config\b))\b', body, re.I):
        return False
    return (len(re.findall(r'\bexecute\b', body, re.I)) == 1
            and all(re.search(pattern, body, re.I) for pattern in (
                r'\bEXECUTE\s+v_def\s*;', r'v_def\s*:=\s*pg_get_functiondef\(',
                r'v_def\s*:=\s*replace\(v_def,', r'md5\(pg_get_functiondef\(r\.signature::regprocedure\)\)')))


# ---- A CHANGE THAT TOUCHES NOTHING THE ENGINE USES (2026-12-27, owner order) ----
# Mirrors engineObjectsChanged() in scripts/ci/non-engine-migration.mjs, which says
# why; tests/non-engine-migrations-skip-engine-cutover-wait.law.test.ts holds the two
# to one answer on every migration of the repository.
SURFACE_FILE = 'scripts/ci/engine-database-surface.json'
_KIND = r'(?:TABLE|VIEW|MATERIALIZED\s+VIEW|FUNCTION|PROCEDURE|SEQUENCE|TYPE|DOMAIN)'
_IDENT = r'((?:"?\w+"?\.)?"?\w+"?)'
_A = re.IGNORECASE | re.ASCII
_OUTSIDE_TARGETS = (
    re.compile(r'^(?:CREATE|ALTER|DROP)\s+(?:OR\s+REPLACE\s+)?(?:TEMP\s+|TEMPORARY\s+)?(?:UNLOGGED\s+)?'
               + _KIND + r'\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?(?:ONLY\s+)?' + _IDENT, _A),
    re.compile(r'^CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(?:"?\w+"?\s+)?ON\s+(?:ONLY\s+)?'
               + _IDENT, _A),
    re.compile(r'^(?:CREATE|ALTER|DROP)\s+(?:OR\s+REPLACE\s+)?(?:CONSTRAINT\s+)?(?:TRIGGER|POLICY)\s+(?:IF\s+EXISTS\s+)?'
               r'(?:"[^"]+"|\w+)\s[^;]*?\bON\s+' + _IDENT, _A),
    re.compile(r'^COMMENT\s+ON\s+(?:' + _KIND + r'|COLUMN|INDEX|TRIGGER\s+\w+\s+ON|POLICY\s+(?:"[^"]+"|\w+)\s+ON|CONSTRAINT\s+\w+\s+ON)\s+'
               + _IDENT, _A),
)
_ROWS_ONLY = re.compile(
    r'^(?:BEGIN|COMMIT|START\s+TRANSACTION|SET\s+(?:LOCAL\s+)?(?:lock_timeout|statement_timeout|search_path|timezone|ca\.\w+)\b'
    r'|SET\s+CONSTRAINTS|SELECT|INSERT|UPDATE|DELETE|WITH|NOTIFY|ANALYZE)\b', _A)
_WRITES_OBJECTS = re.compile(
    r'\bEXECUTE\b(?!\s+(?:ON|FUNCTION|PROCEDURE)\b)|\b(?:CREATE|ALTER|DROP)\s+'
    r'(?:OR\s+REPLACE|TEMP|TEMPORARY|UNLOGGED|UNIQUE|MATERIALIZED|CONSTRAINT|RECURSIVE|'
    r'GLOBAL|LOCAL|TABLE|VIEW|INDEX|FUNCTION|PROCEDURE|ROUTINE|AGGREGATE|TRIGGER|EVENT|'
    r'POLICY|RULE|SEQUENCE|TYPE|DOMAIN|SCHEMA|ROLE|USER|GROUP|EXTENSION|PUBLICATION|'
    r'SUBSCRIPTION|DATABASE|SYSTEM|DEFAULT|STATISTICS|COLLATION|CONVERSION|CAST|OPERATOR|'
    r'SERVER|FOREIGN|LANGUAGE|TRUSTED|TRANSFORM|TABLESPACE|TEXT|ACCESS|OWNED|LARGE)'
    r'\b|\b(?:GRANT|REVOKE|TRUNCATE)\s', _A)
_RELEASE_MACHINERY = re.compile(
    r'^(?:engine_|maintenance_|fn_engine_|fn_ca_engine_|fn_ca_(?:break_window|release_freeze|installed_migration|'
    r'migration_applier|manual_ddl|merge_window)|fn_platform_|fn_thaw_|fn_freeze_|fn_\w*maintenance)', re.ASCII)
_FINDS_BY_PATTERN = re.compile(r'(?:\bLIKE\b|\bSIMILAR\s+TO\b|~)', _A)
# Rows are not part of an engine release, but these rows are the engine's own switches.
_HORSE_SETTINGS = re.compile(r'\b(?:fn_ca_horse_option_|ca_horse_)\w*', _A)
_LINKED = re.compile(r'\bREFERENCES\s+' + _IDENT, _A)
_TABLE_OF_PLAY = re.compile(
    r'^(?:hands?|hand_.+|tables|table_.+|tournaments?|tournament_.+|cash_.+|lightning_.+|f06_.+|engine_.+|chip_ledger|club_members)$')
_CATALOG = re.compile(r'\b(?:pg_proc|pg_class|pg_tables|pg_views|pg_trigger|pg_policies|information_schema)\b', _A)
_NAMED_IN_BLOCK = re.compile(
    r"""'\s*"?(?:(?:public|smarter_private)"?\.)?"?([a-z_]\w*)"?\s*(?=['(,])"""
    r"""|\b(?:TABLE|VIEW|FUNCTION|PROCEDURE|SEQUENCE|TYPE|ON|EXISTS|ONLY)\s+"?(?:(?:public|smarter_private)"?\.)?"?([a-z_]\w*)"?""", _A)
_ONLY_NAMES = re.compile(r'[\w\s.,"()[\]]*', re.ASCII)
_FROM_A_DEFINITION = re.compile(
    r'^(?:(?:regexp_)?replace\s*\(\s*)*(?:pg_get_functiondef\s*\(|(\w+)\s*(?:$|[,;)]))', _A)
_STRUCTURE = re.compile(r'\b(?:SET\s+SCHEMA|INHERITS?|(?:ATTACH|DETACH)\s+PARTITION)\b', _A)
_PG_TEMP = re.compile(r'\bpg_temp\s*\.', _A)


def _surface_of(text):
    """The names of a surface file's text, or None: then nothing more is let through."""
    try:
        names = json.loads(text)['names']
    except (ValueError, KeyError, TypeError):
        return None
    return frozenset(names) if isinstance(names, list) and len(names) > 500 else None


def _recorded_surface():
    try:
        return _surface_of((Path(__file__).resolve().parents[2] / SURFACE_FILE).read_text(encoding='utf-8'))
    except (OSError, IndexError, UnicodeDecodeError):
        return None


def _statements_with_texts(text):
    out, buf, texts, i, n = [], [], [], 0, len(text)

    def push():
        stmt = ' '.join(''.join(buf).split())
        if stmt:
            out.append((stmt, '\n'.join(texts), list(texts)))
        buf.clear()
        texts.clear()

    while i < n:
        if text.startswith('--', i):
            end = text.find('\n', i)
            i = n if end < 0 else end
            buf.append(' ')
        elif text.startswith('/*', i):
            end = text.find('*/', i + 2)
            if end < 0:
                return None
            i = end + 2
            buf.append(' ')
        elif text[i] == "'":
            # A quote read wrongly could hide a command: E'..' has its own escapes, U&'..' is refused.
            before = ''.join(buf[-3:])
            if re.search(r'U&$', before, _A):
                return None
            escapes = bool(re.search(r'(?:^|\W)E$', before, _A))
            end = i + 1
            while True:
                if escapes:
                    while end < n and text[end] != "'":
                        end += 2 if text[end] == '\\' else 1
                else:
                    end = text.find("'", end)
                if end < 0 or end >= n:
                    return None
                if text[end + 1:end + 2] != "'":
                    break
                if not escapes and text[end - 1] == '\\':
                    return None
                end += 2
            texts.append(text[i + 1:end])
            i = end + 1
            buf.append(' __STR__ ')
        elif text[i] == '$':
            tag = _DOLLAR_TAG_RE.match(text, i)
            if not tag:
                buf.append('$')
                i += 1
                continue
            end = text.find(tag[0], i + len(tag[0]))
            if end < 0:
                return None
            texts.append(re.sub(r'--[^\n]*', ' ', text[i + len(tag[0]):end]))
            i = end + len(tag[0])
            buf.append(' __DOLLAR__ ')
        elif text[i] == ';':
            push()
            i += 1
        else:
            buf.append(text[i])
            i += 1
    push()
    return out


def _rewrites_definitions(statements):
    """True only when all a block executes is a definition changed by replace() (see commandsOf()
    in non-engine-migration.mjs, which says why)."""
    code = ' ; '.join(statements)
    executed = [m[1].strip() for m in
                re.finditer(r'\bEXECUTE\b\s*(?!\s*(?:ON|FUNCTION|PROCEDURE)\b)([^;]*)', code, _A)]
    if not executed or not re.search(r'\bpg_get_functiondef\s*\(', code, _A):
        return False
    seen = set()

    def from_a_definition(text):
        if re.search(r'\b(?:INTO|USING)\b', text, _A):
            return False
        found = _FROM_A_DEFINITION.search(text)
        if not found:
            return False
        variable = found[1]
        if not variable or variable.lower() in seen:
            return True
        seen.add(variable.lower())
        if re.search(r'\bINTO\b[^;]*\b' + variable + r'\b', code, _A):
            return False
        given = [(m[1] if m[1] is not None else m[2]).strip() for m in re.finditer(
            r'\b' + variable + r'\s+(?:CONSTANT\s+)?text\s*(?::=|DEFAULT\b|=)\s*([^;]*)|\b'
            + variable + r'\s*:=\s*([^;]*)', code, _A)]
        return bool(given) and all(from_a_definition(one) for one in given)

    return all(from_a_definition(one) for one in executed)


def _commands_of(block):
    """All of a block, or, when it only rewrites definitions, all but the text it moves."""
    parts = _statements_with_texts(block)
    if not parts or not _rewrites_definitions([stmt for stmt, _, _ in parts]):
        return block
    return ';\n'.join(
        '\n'.join([stmt] + [f"'{text}'" for text in texts
                            if _ONLY_NAMES.fullmatch(text) or _WRITES_OBJECTS.search(text)])
        for stmt, _, texts in parts)


def engine_objects_changed(text, surface):
    """The engine's names that a migration changes; ['?'] when a statement cannot be judged."""
    if not surface:
        return ['?']
    statements = _statements_with_texts(text)
    if not statements:
        return ['?']
    touched, blocks, helper = set(), [], False

    def judge(raw):
        parts = raw.replace('"', '').lower().split('.')
        schema, name = (parts[0] if len(parts) > 1 else 'public'), parts[-1]
        if schema == 'pg_temp':
            return
        if schema not in ('public', 'smarter_private'):
            touched.add('?')
        elif name in surface or _RELEASE_MACHINERY.match(name):
            touched.add(name)

    for stmt, texts, _ in statements:
        if _STRUCTURE.search(stmt) or _DOMAIN_GLOBAL_FORBIDDEN_RE.search(stmt):
            return ['?']
        if re.match(r'DO\b', stmt, _A):
            blocks.append(texts)
            continue
        if _ROWS_ONLY.match(stmt):
            setting = _HORSE_SETTINGS.search(stmt)
            if setting:
                touched.add(setting[0].lower())
            if _PG_TEMP.search(stmt):
                blocks.append("pg_temp. '" + "' '".join(texts.split('\n')) + "'")
            continue
        if re.match(r'(?:GRANT|REVOKE)\b', stmt, _A):
            named = re.search(r'\bON\s+(?:ALL\b|SCHEMA\b|(?:FUNCTION|PROCEDURE|TABLE|SEQUENCE)\s+)?(.*?)\s+(?:TO|FROM)\s', stmt, _A)
            if not named or not named[1] or re.search(r'\bON\s+(?:ALL|SCHEMA)\b', stmt, _A):
                return ['?']
            for part in re.sub(r'\([^)]*\)', '', named[1]).split(','):
                judge(part.strip())
            continue
        target = next((m[1] for m in (p.search(stmt) for p in _OUTSIDE_TARGETS) if m and m[1]), None)
        if not target:
            return ['?']
        if re.match(r'COMMENT\s+ON\s+COLUMN\b', stmt, _A):
            column = re.match(r'COMMENT\s+ON\s+COLUMN\s+([\w".]+)', stmt, _A)[1].split('.')
            judge('.'.join(column[:-1]))
            continue
        judge(target)
        # A new name, and a link that puts a rule on a table of play, change that table too.
        renamed = re.search(r'\bRENAME\s+TO\s+("?\w+"?)', stmt, _A)
        if renamed:
            judge(renamed[1])
        for linked in _LINKED.finditer(stmt):
            name = linked[1].replace('"', '').lower().split('.')[-1]
            if _TABLE_OF_PLAY.match(name):
                touched.add(name)
        if re.match(r'"?pg_temp"?\.', target, _A) and _WRITES_OBJECTS.search(texts):
            helper = True
    for block in map(_commands_of, blocks):
        if not _WRITES_OBJECTS.search(block) and not (helper and _PG_TEMP.search(block)):
            continue
        if _DOMAIN_GLOBAL_FORBIDDEN_RE.search(block):
            touched.add('?')
        if _CATALOG.search(block) and _FINDS_BY_PATTERN.search(block):
            touched.add('?')
        for m in _NAMED_IN_BLOCK.finditer(block):
            name = (m[1] or m[2]).lower()
            # A bare quoted word can be a key or a sentence's first word; 'f(' and TABLE f are names.
            is_a_name = m[2] or block[m.end():m.end() + 1] == '('
            if name in surface or (is_a_name and _RELEASE_MACHINERY.match(name)):
                touched.add(name)
    return sorted(touched)


def _is_outside_the_engine(text, surface):
    if re.search(r'^--\s*(?:@install-window:|SUPERSEDED BY\b)', text, re.MULTILINE | re.IGNORECASE):
        return False
    return not engine_objects_changed(text, surface)


def engine_inert(text, surface=None):
    """True only when the migration is machine-verified engine-inert: an O33
    horse-option whitelist register migration, a Wave B-2 non-engine table
    migration, or a verified non-engine application domain migration (Home
    Games, Referrals, Promo Notices, Daily Digest, Hub UI, etc.) with zero
    engine references; or a migration that changes nothing the engine uses."""
    if not isinstance(text, str) or not text.strip() or '\x00' in text:
        return False
    return (
        _is_outside_the_engine(text, surface or _recorded_surface())
        or _is_horse_option_register_inert(text)
        or _is_non_engine_table_inert(text)
        or _is_non_engine_domain_inert(text)
    )


def _migration_blobs(repo, sha):
    """{version: [(path, blob), ...]} of the tree's migration files."""
    blobs = {}
    for line in git(repo, 'ls-tree', '-r', sha, '--', MIGRATIONS).splitlines():
        meta, _, path = line.partition('\t')
        parts = meta.split()
        match = TREE_FILE.fullmatch(path.rsplit('/', 1)[-1])
        if len(parts) == 3 and parts[1] == 'blob' and match:
            blobs.setdefault(match[1], []).append((path, parts[2]))
    return blobs


def inert_versions(repo, control, *others):
    """Versions whose one file in control's tree is engine_inert() and which
    none of `others` (the exact target) ships. A certified copy holds what its
    target ships (the candidate's own files are required by version and name),
    so only versions merged after the target can be missing from it. Fail safe:
    no control, an invalid SHA or anything git cannot list or show returns an
    empty set, which leaves nothing out."""
    try:
        for sha in (control, *others):
            if not isinstance(sha, str) or not re.fullmatch(r'[0-9a-f]{40}', sha):
                return frozenset()
        if control in others:
            return frozenset()
        # Reject unknown/unfetched SHAs locally without triggering a slow
        # promisor remote fetch; real commits exist locally even in
        # --filter=blob:none / --filter=tree:0 partial clones, while blobs
        # below still fetch normally through git() / cat-file --batch.
        unique_shas = list(dict.fromkeys((control, *others)))
        check = subprocess.run(
            ['git', '-C', repo, 'cat-file', '--batch-check=%(objecttype)'],
            input=('\n'.join(unique_shas) + '\n').encode('ascii'),
            capture_output=True,
            timeout=15,
            env={**os.environ, 'GIT_NO_REPLACE_OBJECTS': '1', 'GIT_NO_LAZY_FETCH': '1'},
        )
        if check.returncode or any(
            line not in ('commit', 'tree', 'tag')
            for line in check.stdout.decode('ascii', errors='replace').splitlines()
        ) or len(check.stdout.splitlines()) != len(unique_shas):
            return frozenset()
        mine = _migration_blobs(repo, control)
        theirs = [_migration_blobs(repo, sha) for sha in others]
        if others:
            diff_candidates = [
                (version, entries[0][1])
                for version, entries in mine.items()
                if len(entries) == 1 and not any(version in other for other in theirs)
            ]
            if not diff_candidates:
                return frozenset()
        else:
            diff_candidates = None
        try:
            surface = _surface_of(git(repo, 'show', f'{control}:{SURFACE_FILE}'))
        except (OSError, RuntimeError, ValueError, subprocess.SubprocessError):
            surface = None
        if diff_candidates is not None and len(diff_candidates) <= 1000:
            candidates = diff_candidates
        else:
            hits = git(repo, 'grep', '-l', '-E', '-e', INERT_HINT, control, '--', MIGRATIONS, ok=(0, 1))
            candidates = []
            for hit in hits.splitlines():
                path = hit.split(':', 1)[1] if hit.startswith(control + ':') else hit
                match = TREE_FILE.fullmatch(path.rsplit('/', 1)[-1])
                if not match or len(mine.get(match[1], [])) != 1 or mine[match[1]][0][0] != path:
                    continue
                version, blob = match[1], mine[match[1]][0][1]
                if any(version in other for other in theirs):
                    continue
                candidates.append((version, blob))
        if not candidates:
            return frozenset()
        batch_in = ('\n'.join(blob for _, blob in candidates) + '\n').encode('ascii')
        raw = subprocess.run(
            ['git', '-C', repo, 'cat-file', '--batch'],
            input=batch_in,
            capture_output=True,
            timeout=30,
            env={**os.environ, 'GIT_NO_REPLACE_OBJECTS': '1'},
        )
        if raw.returncode:
            return frozenset()
        buf = raw.stdout
        pos = 0
        found = set()
        for version, expected_blob in candidates:
            nl = buf.find(b'\n', pos)
            if nl < 0:
                return frozenset()
            header = buf[pos:nl].decode('ascii', errors='strict').split()
            pos = nl + 1
            if len(header) != 3 or header[0] != expected_blob or header[1] != 'blob':
                return frozenset()
            size = int(header[2])
            if pos + size + 1 > len(buf) or buf[pos + size:pos + size + 1] != b'\n':
                return frozenset()
            content = buf[pos:pos + size]
            pos += size + 1
            try:
                text = content.decode('utf-8')
            except UnicodeDecodeError:
                continue
            if engine_inert(text, surface):
                found.add(version)
        if pos != len(buf):
            return frozenset()
        return frozenset(found)
    except (OSError, RuntimeError, ValueError, subprocess.SubprocessError):
        return frozenset()


INERT_SUBSET_LIMIT = 10
# O(1) full-drop ceiling (2026-12-23): when all post-certification non-engine
# migrations are absent from the Backup copy (the standard case), removing all
# `held` inert versions in one hash check handles up to 100 non-engine installs
# per cycle without exponential subset search; partial subsets remain bounded
# at INERT_SUBSET_LIMIT.
INERT_FULL_DROP_LIMIT = 100


def bounded_inert(inert, production):
    """`inert`, or nothing when production holds more of it than the cutover
    can try in O(1) full-drop (INERT_FULL_DROP_LIMIT), so a copy the selector
    accepts is one the cutover can recognise."""
    return inert if len([v for v in inert if v in production]) <= INERT_FULL_DROP_LIMIT else frozenset()


def inert_left_out(production, inert, certified):
    """The engine-inert versions whose removal from production's comparable set
    gives exactly the certified digest, or None. First tries dropping ALL held
    inert versions in O(1) (up to INERT_FULL_DROP_LIMIT, covering the standard
    case where all post-certification non-engine migrations landed after the
    Backup dump), then leaves out only the newest of them (a copy taken between two installs),
    then falls back to partial subsets up to INERT_SUBSET_LIMIT."""
    held = sorted(v for v in inert if v in production)
    if not held or len(held) > INERT_FULL_DROP_LIMIT:
        return None
    held_set = set(held)
    if digest({v: n for v, n in production.items() if v not in held_set}) == certified:
        return held
    # The copy may already hold the older of them: leave out the newest one, two, three ...
    for first in range(len(held) - 1, 0, -1):
        newest = set(held[first:])
        if digest({v: n for v, n in production.items() if v not in newest}) == certified:
            return sorted(newest)
    if len(held) > INERT_SUBSET_LIMIT:
        return None
    for mask in range(1, (1 << len(held)) - 1):
        drop = [v for i, v in enumerate(held) if mask >> i & 1]
        if digest({v: n for v, n in production.items() if v not in drop}) == certified:
            return drop
    return None


def inert_note(copy, production, inert):
    """The inert versions on which the copy and production actually differ."""
    left = sorted(v for v in inert if copy.get(v, ...) != production.get(v, ...))
    return '; left out as engine-inert: ' + ', '.join(left) if left else ''


def evidence_module():
    """server/standby/schema-evidence.py: the one definition of the evidence."""
    path = Path(__file__).resolve().parents[2] / 'server/standby/schema-evidence.py'
    spec = importlib.util.spec_from_file_location('schema_evidence', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def rows_of(migrations):
    """{version: name} from the evidence's [[version, name], ...]."""
    if not isinstance(migrations, list) or not migrations:
        raise ValueError('installed migration set is empty or unreadable')
    rows = {}
    for row in migrations:
        if (not isinstance(row, list) or len(row) != 2 or not isinstance(row[0], str) or not row[0]
                or (row[1] is not None and not isinstance(row[1], str)) or row[0] in rows):
            raise ValueError('installed migration set has a malformed or repeated row')
        rows[row[0]] = row[1]
    return rows


def canonical(rows):
    return json.dumps([[v, rows[v]] for v in sorted(rows)], separators=(',', ':'), ensure_ascii=False)


def digest(rows):
    return hashlib.sha256(canonical(rows).encode()).hexdigest()


def git(repo, *args, ok=(0,)):
    result = subprocess.run(['git', '-C', repo, *args], capture_output=True, timeout=30,
                            env={**os.environ, 'GIT_NO_REPLACE_OBJECTS': '1'})
    if result.returncode not in ok:
        raise RuntimeError('git ' + args[0] + ' failed')
    return result.stdout.decode()


def window_versions(repo, sha):
    """Versions of the migration files in the exact tree that install in the break."""
    if not re.fullmatch(r'[0-9a-f]{40}', sha):
        raise ValueError('target SHA is invalid')
    hits = git(repo, 'grep', '-l', '-E', '-e', WINDOW_ANNOTATION, sha, '--', MIGRATIONS, ok=(0, 1))
    versions = set()
    for hit in hits.splitlines():
        path = hit.split(':', 1)[1] if hit.startswith(sha + ':') else hit
        match = FILE.fullmatch(path.rsplit('/', 1)[-1])
        if match:
            versions.add(match[1])
    return versions


def resolve_superseded(marks, present):
    """Versions whose supersession resolves, fail closed.

    `marks` maps a version to the successor its head names; `present` is the
    tree's version set. A file is skipped only when following SUPERSEDED BY
    from it reaches, without revisiting any version, a present file that is
    itself still required: one with no mark, or one whose own successor is
    absent. A cycle, or a chain that only reaches files lacking from the
    tree, leaves every file on it required."""
    skipped = set()
    for version in marks:
        current, seen = version, {version}
        while True:
            successor = marks[current]
            if successor not in present:
                resolved = current != version  # current is the required endpoint
                break
            if successor in seen:
                resolved = False  # a cycle never removes a requirement
                break
            if successor not in marks:
                resolved = True
                break
            seen.add(successor)
            current = successor
        if resolved:
            skipped.add(version)
    return skipped


def superseded_versions(repo, sha):
    """Versions of the migration files in the exact tree whose head says
    "-- SUPERSEDED BY <version>" naming another file present in that tree,
    resolved by resolve_superseded(). The protected applier refuses such a
    file ("must never run") and its successor installs instead, so production
    never records it. Same marker rule as supersededBy() in
    scripts/ci/check-migrations-are-live.mjs and engine-release-window-doors.py."""
    if not re.fullmatch(r'[0-9a-f]{40}', sha):
        raise ValueError('target SHA is invalid')
    present = set()
    for path in git(repo, 'ls-tree', '--name-only', sha, '--', MIGRATIONS).split():
        match = FILE.fullmatch(path.rsplit('/', 1)[-1])
        if match:
            present.add(match[1])
    hits = git(repo, 'grep', '-l', '-E', '-e', SUPERSEDED_ANNOTATION, sha, '--', MIGRATIONS, ok=(0, 1))
    marks = {}
    for hit in hits.splitlines():
        path = hit.split(':', 1)[1] if hit.startswith(sha + ':') else hit
        match = FILE.fullmatch(path.rsplit('/', 1)[-1])
        if not match:
            continue
        mark = re.search(r'^--\s*SUPERSEDED BY\s+(\d{14})\b', git(repo, 'show', sha + ':' + path)[:400], re.M)
        if mark and mark[1] != match[1]:
            marks[match[1]] = mark[1]
    return resolve_superseded(marks, present)


def recorded_names(repo, target):
    """Read claims from the exact target, not the operator's mutable checkout.

    The working-tree recording-only.mjs guard permits unknown/malformed claims
    to fall back to ordinary SQL review. Release admission cannot use that
    fallback to guess an installed name. Reject ambiguous claims here; require
    the same exact path/version/file-byte MD5 binding before using any name.
    Historical trees without a manifest grant no recorded-name overrides.
    """
    if not git(repo, 'ls-tree', '--name-only', target, '--', RECORDINGS).strip():
        return {}
    def unique_object(pairs):
        value = {}
        for key, item in pairs:
            if key in value:
                raise ValueError('recorded migration manifest repeats a JSON field')
            value[key] = item
        return value
    doc = json.loads(git(repo, 'show', target + ':' + RECORDINGS), object_pairs_hook=unique_object)
    if not isinstance(doc, dict) or not isinstance(doc.get('recordings'), list):
        raise ValueError('recorded migration manifest has no recordings array')
    rows, paths = {}, set()
    for row in doc['recordings']:
        if not isinstance(row, dict):
            raise ValueError('recorded migration claim is malformed')
        version, path, name, md5 = (row.get(k) for k in ('version', 'file', 'name', 'md5'))
        match = FILE.fullmatch(path[len(MIGRATIONS):]) if isinstance(path, str) and path.startswith(MIGRATIONS) else None
        if (not isinstance(version, str) or not re.fullmatch(r'[0-9]{14}', version)
                or not match or match[1] != version
                or not isinstance(name, str) or not re.fullmatch(r'[A-Za-z0-9_.-]+', name)
                or not isinstance(md5, str) or not re.fullmatch(r'[0-9a-f]{32}', md5)):
            raise ValueError('recorded migration claim has an invalid version, path, name or MD5')
        if version in rows or path in paths:
            raise ValueError('recorded migration manifest repeats a version or path')
        rows[version] = row
        paths.add(path)
    return rows


def required_by(repo, serving, target, skip=frozenset()):
    """{version: name} of the migration files the exact candidate adds or
    changes relative to serving, less `skip` (window files, installed inside
    the break) and less files the candidate marks SUPERSEDED BY a successor
    in its own tree (the applier refuses them; the successor is required in
    their place). Ordinary files use their filename slug. A byte-exact recording
    instead names the immutable installed history entry in the target manifest;
    it neither changes production history nor authorizes replaying the SQL."""
    for sha in (serving, target):
        if not re.fullmatch(r'[0-9a-f]{40}', sha):
            raise ValueError('expected exact commit SHAs')
    skip = set(skip) | superseded_versions(repo, target)
    recordings = recorded_names(repo, target)
    paths_by_version = {}
    for path in git(repo, 'ls-tree', '-r', '--name-only', target, '--', MIGRATIONS).splitlines():
        match = FILE.fullmatch(path.rsplit('/', 1)[-1])
        if match:
            paths_by_version.setdefault(match[1], []).append(path)
    required = {}
    for path in git(repo, 'diff', '--no-renames', '--name-only', '--diff-filter=AM', serving, target,
                    '--', MIGRATIONS).splitlines():
        match = FILE.fullmatch(path.rsplit('/', 1)[-1])
        if match and match[1] not in skip:
            version, name = match[1], match[2]
            if paths_by_version.get(version) != [path]:
                raise ValueError('candidate migration version collides: ' + version)
            row = recordings.get(version)
            if row:
                if row['file'] != path:
                    raise ValueError('recorded migration path differs from candidate: ' + version)
                contents = git(repo, 'show', target + ':' + path).encode('utf-8')
                if hashlib.md5(contents).hexdigest() != row['md5']:
                    raise ValueError('recorded migration bytes differ from target manifest: ' + version)
                name = row['name']
            required[version] = name
    return required


def tree_versions(repo, *shas):
    """Versions of every migration file in the union of the exact trees, or
    None unless every SHA is given and its tree lists. None leaves nothing out
    (A FOREIGN MIGRATION IS NOT OURS): an unreadable tree never certifies more
    than before."""
    if not shas:
        return None
    versions = set()
    for sha in shas:
        if not isinstance(sha, str) or not re.fullmatch(r'[0-9a-f]{40}', sha):
            return None
        try:
            listing = git(repo, 'ls-tree', '-r', '--name-only', sha, '--', MIGRATIONS)
        except (OSError, RuntimeError, ValueError, subprocess.SubprocessError):
            return None
        found = set()
        for path in listing.splitlines():
            match = TREE_FILE.fullmatch(path.rsplit('/', 1)[-1])
            if match:
                found.add(match[1])
        if not found:
            return None
        versions |= found
    return versions


def ours(rows, tree, inert=frozenset()):
    """The rows whose version the tree ships (every row when tree is None),
    less engine-inert versions (inert_versions(); none when empty)."""
    return {v: n for v, n in rows.items() if (tree is None or v in tree) and v not in inert}


def foreign_note(rows, tree):
    count = len(rows) - len(ours(rows, tree))
    return f'; {count} version(s) Club Arena never shipped left out' if count else ''


def comparable(rows, windows, tree=None, inert=frozenset()):
    return {v: n for v, n in ours(rows, tree, inert).items() if v not in windows}


def lacking_required(required, installed):
    # Preserve the applier's historical 55-character name representation.
    return sorted(v for v, name in required.items() if installed.get(v) not in (name, name[:55]))


def compare(copy, production):
    """What separates the copy's set from production's (all sorted)."""
    return {
        'missing': sorted(v for v in production if v not in copy),
        'extra': sorted(v for v in copy if v not in production),
        'differs': sorted(v for v in copy if v in production and copy[v] != production[v]),
    }


def describe(difference, limit=5):
    parts = []
    for key, words in (('missing', 'lacks installed migration'), ('extra', 'holds migration production does not have'),
                       ('differs', 'holds a different name for')):
        items = difference[key]
        if items:
            shown = ', '.join(items[:limit]) + (f' and {len(items) - limit} more' if len(items) > limit else '')
            parts.append(f'{words} {shown}')
    return '; '.join(parts)


def differing_functions(copy, production):
    return sorted(s for s in set(copy) | set(production) if copy.get(s) != production.get(s))


def read_production_psql(url=None):
    """Production's installed set and required definition hashes, now, through
    the release workflows' read-only DATABASE_URL: the same rows and the same
    hashing as schema-evidence.py capture, so the two compare exactly."""
    url = url or os.environ.get('DATABASE_URL', '')
    if not url:
        raise ValueError('DATABASE_URL is not set; production installed migrations are unreadable')
    se = evidence_module()
    signatures = ','.join("'" + s + "'" for s in se.SIGNATURES)
    sql = ("SELECT json_build_object('migrations', (SELECT json_agg(json_build_array(version,name) "
           "ORDER BY version,name) FROM supabase_migrations.schema_migrations), 'functions', "
           "(SELECT json_object_agg(signature, pg_get_functiondef(to_regprocedure(signature))) "
           f"FROM unnest(ARRAY[{signatures}]) AS signatures(signature)));")
    env = {**os.environ, 'PGOPTIONS': '-c default_transaction_read_only=on -c statement_timeout=30000',
           'PGCONNECT_TIMEOUT': '10'}
    env.pop('LD_LIBRARY_PATH', None)
    result = subprocess.run(['psql', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '--dbname', url],
                            input=sql, capture_output=True, text=True, timeout=90, env=env)
    if result.returncode:
        raise ValueError('production installed migrations are unreadable (psql exit %d)' % result.returncode)
    return production_from(json.loads(result.stdout))


def production_from(doc):
    """{'migrations': {version: name}, 'functions': {signature: sha256}}."""
    se = evidence_module()
    bodies = doc['functions']
    if set(bodies) != set(se.SIGNATURES) or any(not isinstance(b, str) or not b for b in bodies.values()):
        raise ValueError('a required function definition is missing in production')
    return {'migrations': rows_of(doc['migrations']),
            'functions': {s: hashlib.sha256(b.encode()).hexdigest() for s, b in bodies.items()}}


def bound_evidence(evidence_bytes, evidence_sha, dump_sha=None):
    """The copy's evidence, only if it is the file its copy recorded."""
    if not isinstance(evidence_bytes, (bytes, bytearray)) or not evidence_bytes:
        raise ValueError('the copy records no installed schema evidence')
    if not DIGEST.fullmatch(evidence_sha or '') or hashlib.sha256(evidence_bytes).hexdigest() != evidence_sha:
        raise ValueError('schema-evidence.json is not the evidence its copy recorded')
    evidence = evidence_module().validate(json.loads(evidence_bytes.decode()))
    if dump_sha is not None and evidence.get('dumpSha256') != dump_sha:
        raise ValueError('schema evidence is bound to a different dump')
    return evidence


def judge(evidence_bytes, database, production, required=None, tree=None, inert=frozenset()):
    """(ok, reason) for the daily selector. Contents decide; nothing else.
    `required` ({version: name}, or a callable returning it) is read only once
    the copy's set and definitions already equal production's. `tree` is
    tree_versions(target, control): versions outside it are compared on
    neither side; None compares every version. `inert` is
    inert_versions(control, target): compared on neither side (O33)."""
    try:
        if database.get('schemaEvidenceValidated') is not True:
            raise ValueError('the restore did not validate its schema evidence')
        evidence = bound_evidence(evidence_bytes, database.get('schemaEvidenceSha256'), database.get('dumpSha256'))
        copy = rows_of(evidence['migrations'])
    except (KeyError, TypeError, ValueError, AttributeError) as error:
        return False, f'Backup schema evidence is invalid ({error})'
    inert = bounded_inert(inert, production['migrations'])
    difference = compare(ours(copy, tree, inert), ours(production['migrations'], tree, inert))
    note = inert_note(copy, production['migrations'], inert)
    if any(difference.values()):
        return False, 'Backup copy ' + describe(difference) + note
    changed = differing_functions(evidence['functions'], production['functions'])
    if changed:
        return False, 'Backup copy does not hold production\'s definition of ' + ', '.join(changed[:5])
    if callable(required):
        required = required()
    lacking = lacking_required(required or {}, copy)
    if lacking:
        return False, 'Backup copy lacks the exact candidate migration(s) ' + ', '.join(lacking[:5])
    return True, (f'Backup copy holds production\'s installed migrations {digest(ours(copy, tree, inert))[:12]}'
                  + foreign_note(production['migrations'], tree) + note)


def recently_added(repo, control, hours=26):
    """Versions of ordinary migration files control's first-parent line added
    in the last `hours`. The commit time only chooses which files to wait for;
    whether one is installed is read from production."""
    if not re.fullmatch(r'[0-9a-f]{40}', control):
        raise ValueError('control SHA is invalid')
    names = git(repo, 'log', '--first-parent', f'--since={hours} hours ago', '--diff-filter=A', '--name-only',
                '--format=', control, '--', MIGRATIONS).split()
    windows = window_versions(repo, control)
    # A superseded file never installs, so a refresh never waits for it.
    windows |= superseded_versions(repo, control)
    present = set(git(repo, 'ls-tree', '--name-only', control, '--', MIGRATIONS).split())
    versions = set()
    for path in names:
        match = FILE.fullmatch(path.rsplit('/', 1)[-1])
        if path in present and match and match[1] not in windows:
            versions.add(match[1])
    return versions


def await_installed(versions, read, wait, pause=20, clock=time.time, sleep=time.sleep):
    """Production once every version is installed or `wait` runs out.

    A merged migration installs about a minute after its merge (Apply Merged
    Migration); a copy exported in that minute would lack it, so a refresh
    waits for it first, bounded."""
    deadline = clock() + wait
    while True:
        production = read()
        pending = sorted(v for v in versions if v not in production['migrations'])
        if not pending or clock() >= deadline:
            return production, pending
        sleep(min(pause, max(1, deadline - clock())))


def refresh_due(evidence_bytes, evidence_sha, production, tree=None, inert=frozenset()):
    """(due, reason). Absent, unbound or different evidence is always due.
    Versions outside `tree` (tree_versions() of --control and --sha) are
    compared on neither side; None compares every version."""
    now = digest(production['migrations'])
    try:
        evidence = bound_evidence(evidence_bytes, evidence_sha)
        copy = rows_of(evidence['migrations'])
    except (KeyError, TypeError, ValueError, AttributeError) as error:
        return True, f'{error}; production holds {len(production["migrations"])} migrations ({now[:12]})'
    inert = bounded_inert(inert, production['migrations'])
    difference = compare(ours(copy, tree, inert), ours(production['migrations'], tree, inert))
    note = inert_note(copy, production['migrations'], inert)
    if any(difference.values()):
        return True, f'the copy ({digest(copy)[:12]}) {describe(difference)}; production holds {now[:12]}{note}'
    changed = differing_functions(evidence['functions'], production['functions'])
    if changed:
        return True, 'the copy does not hold production\'s definition of ' + ', '.join(changed[:5])
    return False, (f'the copy holds production\'s installed set {now[:12]} and its required definitions'
                   + foreign_note(production['migrations'], tree) + note)


def named_set(description):
    """What a certificate's status names: '<installed set>' or '<installed
    set>+<engine set>'; None when it names neither."""
    match = CERTIFIED.search(description or '')
    return match and match[2] + (f'+{match[1]}' if match[1] else '')


def engine_set(rows, windows, tree, inert):
    """The first 32 digits of the comparable set's digest, less `inert`."""
    return digest(comparable(rows, windows, tree, inert))[:32]


def cutover_answer(rows, named, windows, tree=None, inert=frozenset()):
    """The cutover's own question, asked by status() and by the selector: is
    production (`rows`) the set the certificate names (named_set), or that set
    but for engine-inert versions? Returns {ok, compared, now, left}."""
    certified, _, engine = named.partition('+')
    compared = comparable(rows, windows, tree)
    now = digest(compared)
    left = None
    if now != certified:
        if not engine:
            left = inert_left_out(compared, inert, certified)
        elif engine_set(rows, windows, tree, inert) == engine:
            left = sorted(v for v in inert if v in compared)
    return {'ok': now == certified or left is not None, 'compared': compared, 'now': now, 'left': left}


def tree_names(repo, *shas):
    """{version: name} of the trees' migration files; the first tree wins."""
    names = {}
    for sha in shas:
        for path in git(repo, 'ls-tree', '-r', '--name-only', sha, '--', MIGRATIONS).splitlines():
            match = FILE.fullmatch(path.rsplit('/', 1)[-1])
            if match:
                names.setdefault(match[1], match[2])
    return names


def name_the_difference(compared, certified, shipped, inert=frozenset(), files=None, limit=10):
    """The versions that separate production's compared set from the digest
    the certificate names, found by search because a digest lists nothing.

    `shipped` is the exact target's versions, `files` the trees' {version:
    name}. Engine-inert versions decide nothing, so they are left out first;
    an older certificate may name some, so the whole set is tried next.
    Returns (only in production, only in the certificate, proven): proven
    means removing the first and adding the second gives exactly the certified
    digest. Otherwise the first lists, as suspects, the versions newer than
    the target that production holds and no reader calls inert."""
    bases = [{v: n for v, n in compared.items() if v not in inert}]
    if len(bases[0]) != len(compared):
        bases.append(compared)
    newer = [sorted(v for v in base if v not in (shipped or ())) for base in bases]
    for base, late in zip(bases, newer):
        held = inert_left_out(base, frozenset(late), certified)
        if held:
            return held, [], True
    absent = sorted(v for v in (files or {}) if v not in compared)[-limit:]
    for base, late in zip(bases, newer):
        for dropped in ([], late) if late else ([],):
            kept = {v: n for v, n in base.items() if v not in set(dropped)}
            for version in absent:
                for name in dict.fromkeys((files[version], files[version][:55])):
                    if digest({**kept, version: name}) == certified:
                        return dropped, [version], True
    return newer[0], [], False


def listed(versions, limit=10):
    return ', '.join(versions[:limit]) + (f' and {len(versions) - limit} more' if len(versions) > limit else '')


def difference_note(compared, certified, shipped, inert=frozenset(), files=None, copy=None):
    """The refusal's own sentence: which versions, and on which side. `copy`
    (the evidence's rows; the selector has them, the cutover host does not)
    also says whether the copy held them. Never decides anything."""
    extra, gone, proven = name_the_difference(compared, certified.partition('+')[0], shipped, inert, files)
    left = sorted(v for v in inert if v in compared)
    decides = [v for v in extra if v not in inert]
    parts = []
    if proven and decides:
        parts.append('production holds and the certificate does not name ' + listed(decides))
    elif extra:
        parts.append('the exact difference could not be worked out from the digest; production holds these, '
                     'newer than the target: ' + listed(extra))
    if gone:
        parts.append('the certificate names and production does not hold ' + listed(gone))
    if not parts:
        parts.append('the versions that differ could not be worked out from the digest')
    held = [v for v in decides if v in copy] if copy is not None and proven else []
    if held:
        parts.append('the Backup copy does hold ' + listed(held)
                     + ', but the certificate was written from a commit that did not ship it')
    if left:
        parts.append('engine-inert, not counted: ' + listed(left))
    return '; '.join(parts)


def certified_digest(evidence_bytes, certificate, repo, sha, control=None):
    """The comparable set the certificate names, from evidence bound to the
    certified copy (its file digest and its dump). Versions neither the
    target's nor control's tree ships are left out; no control, none are.
    Returns (installed set, engine set, rows held)."""
    database = certificate['database']
    if certificate.get('sha') != sha or database.get('schemaEvidenceValidated') is not True:
        raise ValueError('the certificate is not a validated copy of this SHA')
    evidence = bound_evidence(evidence_bytes, database.get('schemaEvidenceSha256'), database.get('dumpSha256'))
    rows = rows_of(evidence['migrations'])
    tree = tree_versions(repo, sha, control) if control else None
    windows = window_versions(repo, sha)
    inert = inert_versions(repo, control, sha) if control else frozenset()
    return digest(comparable(rows, windows, tree)), engine_set(rows, windows, tree, inert), len(rows)


# ---- the release host: production through the engine's REST credential ----

def read_env(path):
    values = {}
    with open(path, encoding='utf-8') as handle:
        for raw in handle:
            line = raw.strip()
            if not line or line.startswith('#'):
                continue
            if line.startswith('export '):
                line = line[7:].lstrip()
            if '=' not in line:
                continue
            key, value = line.split('=', 1)
            key = key.strip()
            if key not in ('SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'):
                continue
            value = value.strip()
            if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
                value = value[1:-1]
            values[key] = value
    return values


def read_production_rest(env_file):
    """[[version, name], ...] through fn_ca_installed_migration_listing()."""
    fixture = os.environ.get('ENGINE_INSTALLED_MIGRATIONS_PRODUCTION_FIXTURE')
    if fixture:
        with open(fixture, encoding='utf-8') as handle:
            text = handle.read()
        if text == 'unreadable':
            raise ValueError('production listing fixture is unreadable')
        return json.loads(text)
    values = read_env(env_file)
    base = values.get('SUPABASE_URL', '').rstrip('/')
    key = values.get('SUPABASE_SERVICE_ROLE_KEY', '')
    if base != 'https://' + PROJECT_HOST or urlparse(base).netloc != PROJECT_HOST:
        raise ValueError('SUPABASE_URL is not the pinned Club Arena project origin')
    if not key:
        raise ValueError('SUPABASE_SERVICE_ROLE_KEY is absent')
    request = Request(base + '/rest/v1/rpc/fn_ca_installed_migration_listing', data=b'{}', method='POST',
                      headers={'apikey': key, 'Authorization': 'Bearer ' + key,
                               'Content-Type': 'application/json', 'Accept': 'application/json'})
    with urlopen(request, timeout=20) as response:
        return json.loads(response.read().decode())


def certified_set(sha):
    """What the newest backup-engine/certified success names (named_set)."""
    if not re.fullmatch(r'[0-9a-f]{40}', sha):
        raise ValueError('target SHA is invalid')
    fixture = os.environ.get('ENGINE_INSTALLED_MIGRATIONS_STATUS_FIXTURE')
    if fixture:
        with open(fixture, encoding='utf-8') as handle:
            rows = json.load(handle)
    else:
        request = Request(f'{REPO_API}/commits/{sha}/statuses?per_page=100',
                          headers={'Accept': 'application/vnd.github+json',
                                   'User-Agent': 'club-arena-engine-release-installed-migrations'})
        with urlopen(request, timeout=10) as response:
            rows = json.loads(response.read().decode())
    if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
        raise ValueError('certificate statuses are unreadable')
    latest = next((row for row in rows if row.get('context') == CONTEXT), None)
    if not latest or latest.get('state') != 'success':
        raise LookupError('the newest Backup certificate of the target is not a success')
    named = named_set(latest.get('description'))
    if not named:
        raise LookupError('the newest Backup certificate names no installed migration set')
    return named


def generation_control(path=None):
    """The control SHA of the immutable release generation this helper was
    installed into (its control-sha manifest), or '' when there is none, as
    in a source checkout: then status leaves nothing out."""
    path = Path(path) if path else Path(__file__).resolve().parent / 'control-sha'
    try:
        value = path.read_text(encoding='utf-8').strip()
    except (OSError, UnicodeDecodeError):
        return ''
    return value if re.fullmatch(r'[0-9a-f]{40}', value) else ''


def status(env_file, repo, sha, certified, attempts=2, pause=1, control=None):
    """Has production's installed set moved since the copy was certified?

    `certified` is the set the target's newest certificate names, less the
    exact target's own window-declared versions (installed only inside the
    break; their doors are re-read by engine-release-window-doors.py). The
    same versions are left out of production's set here; everything else must
    be identical. Versions neither the target's nor `control`'s tree ships
    are left out, as certified-digest left them out of `certified`; no
    control, or an unreadable tree, leaves none out.
    Any other migration installed after certification refuses: the current
    engine keeps running."""
    if not NAMED.fullmatch(certified or ''):
        print('REFUSED - no certified installed migration set was supplied')
        return REFUSED
    windows = window_versions(repo, sha)
    tree = tree_versions(repo, sha, control) if control else None
    inert = inert_versions(repo, control, sha) if control else frozenset()
    last = None
    for attempt in range(attempts):
        try:
            rows = rows_of(read_production_rest(env_file))
            break
        except (OSError, HTTPError, URLError, ValueError, TypeError, KeyError) as exc:
            last = exc
            if attempt + 1 < attempts:
                time.sleep(pause)
    else:
        print(f'UNKNOWN - production\'s installed migrations could not be compared: {str(last)[:200]}')
        return UNKNOWN
    answer = cutover_answer(rows, certified, windows, tree, inert)
    production, now, left = answer['compared'], answer['now'], answer['left']
    if left is not None:
        print(f'READY - production holds the certified installed migration set {certified[:12]} but for '
              f'{len(left)} engine-inert migration(s), which no engine reads; left out as engine-inert: '
              + ', '.join(left)
              + (f' (this target\'s {len(windows)} break-window file(s) are left to the door check)' if windows else ''))
        return READY
    if not answer['ok']:
        # Found after the verdict; whatever goes wrong here, it is refused.
        try:
            files = tree_names(repo, sha, *([control] if control else []))
            files = {v: n for v, n in files.items() if v not in windows}
            note = difference_note(production, certified, tree_versions(repo, sha), inert, files)
        except Exception as exc:  # noqa: BLE001 - a name is information, never the answer
            note = f'the versions that differ could not be read ({str(exc)[:120]})'
        print(f'REFUSED - production\'s installed migrations ({now[:12]}, {len(production)} rows) are not the '
              f'set the Backup copy was certified with ({certified[:12]}): a migration installed or changed '
              f'after certification, or the certificate does not name it; {note}')
        return REFUSED
    print(f'READY - production still holds the certified installed migration set {now[:12]}'
          + (f' (this target\'s {len(windows)} break-window file(s) are left to the door check)' if windows else ''))
    return READY


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__.split('\n', 1)[0])
    sub = parser.add_subparsers(dest='mode', required=True)
    r = sub.add_parser('refresh-due')
    r.add_argument('--copy-evidence', default='')
    r.add_argument('--copy-evidence-sha', default='')
    r.add_argument('--production', help='a production JSON file (tests); default: DATABASE_URL')
    r.add_argument('--repo', default='.')
    r.add_argument('--control')
    r.add_argument('--sha', help='exact candidate SHA for comparable production digest')
    r.add_argument('--wait', type=int, default=0)
    d = sub.add_parser('certified-digest')
    d.add_argument('--evidence', required=True)
    d.add_argument('--certificate', required=True)
    d.add_argument('--repo', default='.')
    d.add_argument('--sha', required=True)
    d.add_argument('--control', default='', help='the certifying control SHA; its tree is Club Arena\'s too')
    d.add_argument('--with-engine', action='store_true', help='also print the engine set, as <installed>+<engine>')
    c = sub.add_parser('certified')
    c.add_argument('--sha', required=True)
    s = sub.add_parser('status')
    s.add_argument('--env-file', required=True)
    s.add_argument('--repo', required=True)
    s.add_argument('--sha', required=True)
    s.add_argument('--certified', required=True)
    s.add_argument('--control', default='',
                   help='the release control SHA (default: this generation\'s control-sha manifest)')
    p = sub.add_parser('candidate-ready')
    p.add_argument('--repo', default='.')
    p.add_argument('--serving', required=True)
    p.add_argument('--sha', required=True)
    p.add_argument('--production', help='saved installed rows or schema evidence; default: DATABASE_URL')
    args = parser.parse_args(argv)
    if args.mode == 'candidate-ready':
        try:
            required = required_by(args.repo, args.serving, args.sha, window_versions(args.repo, args.sha))
            if args.production:
                with open(args.production, encoding='utf-8') as handle:
                    saved = json.load(handle)
                installed = rows_of(saved['migrations'] if isinstance(saved, dict) else saved)
            else:
                installed = read_production_psql()['migrations']
            lacking = lacking_required(required, installed)
        except (OSError, RuntimeError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as exc:
            print(f'UNKNOWN - candidate migration requirements could not be proved: {str(exc)[:200]}')
            return UNKNOWN
        if lacking:
            print('REFUSED - production lacks the exact candidate migration(s) ' + ', '.join(lacking[:5]))
            return REFUSED
        print(f'READY - production holds all {len(required)} ordinary candidate migrations by version and name')
        return READY
    if args.mode == 'certified':
        try:
            print(certified_set(args.sha))
            return READY
        except LookupError as exc:
            print(f'REFUSED - {exc}', file=sys.stderr)
            return REFUSED
        except (OSError, HTTPError, URLError, ValueError, TypeError, KeyError) as exc:
            print(f'UNKNOWN - the target certificate could not be read: {str(exc)[:200]}', file=sys.stderr)
            return UNKNOWN
    if args.mode == 'status':
        try:
            return status(args.env_file, args.repo, args.sha, args.certified,
                          control=args.control or generation_control())
        except (OSError, RuntimeError, ValueError, subprocess.SubprocessError) as exc:
            print(f'UNKNOWN - {str(exc)[:200]}')
            return UNKNOWN
    if args.mode == 'certified-digest':
        try:
            with open(args.evidence, 'rb') as handle:
                evidence = handle.read()
            with open(args.certificate, encoding='utf-8') as handle:
                certificate = json.load(handle)
            value, engine, count = certified_digest(evidence, certificate, args.repo, args.sha, args.control)
        except (OSError, RuntimeError, ValueError, KeyError, TypeError, AttributeError) as exc:
            print(f'installed migrations: {str(exc)[:300]}', file=sys.stderr)
            return REFUSED
        print(f'{value}+{engine}' if args.with_engine else value)
        print(f'certified copy holds {count} installed migrations; comparable at cutover: {value}', file=sys.stderr)
        return READY
    if args.mode == 'refresh-due':
        def read():
            if args.production:
                with open(args.production, encoding='utf-8') as handle:
                    return production_from(json.load(handle))
            return read_production_psql()
        try:
            waiting = recently_added(args.repo, args.control) if args.control and args.wait > 0 else set()
            production, pending = await_installed(waiting, read, args.wait)
        except (OSError, RuntimeError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as exc:
            print('due=true')
            print(f'reason=production\'s installed migrations are unreadable ({str(exc)[:120]}); refreshing',
                  file=sys.stderr)
            return 0
        try:
            with open(args.copy_evidence, 'rb') as handle:
                evidence = handle.read()
        except OSError:
            evidence = b''
        # Club Arena's versions are those its given trees ship (control, --sha).
        given = [s for s in (args.control, args.sha) if s]
        due_tree = tree_versions(args.repo, *given) if given else None
        # Engine-inert versions are read from control's tree (O33); no control, none.
        due_inert = inert_versions(args.repo, args.control, *([args.sha] if args.sha else [])) \
            if args.control else frozenset()
        due, why = refresh_due(evidence, args.copy_evidence_sha, production, due_tree, due_inert)
        if pending:
            why += f'; still not installed after {args.wait}s: {", ".join(pending[:5])}'
        comparable_sha = args.sha or args.control
        comparable_digest = ''
        if comparable_sha and re.fullmatch(r'[0-9a-f]{40}', comparable_sha):
            try:
                # The same trees certified-digest reads (--sha and --control), else none.
                tree = tree_versions(args.repo, args.sha, args.control) if args.sha and args.control else None
                comparable_digest = digest(comparable(production['migrations'],
                                                      window_versions(args.repo, comparable_sha), tree))
            except (OSError, RuntimeError, ValueError, subprocess.SubprocessError):
                comparable_digest = ''
        print(f'due={"true" if due else "false"}')
        print(f'production={digest(production["migrations"])}')
        print(f'pending={",".join(pending)}')
        if comparable_digest:
            print(f'comparable={comparable_digest}')
        print(f'reason={why}', file=sys.stderr)
        return 0
    return 2


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
