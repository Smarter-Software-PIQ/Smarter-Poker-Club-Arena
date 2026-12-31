/**
 * NON-ENGINE MIGRATION CLASSIFIER (2026-12-22, owner direction).
 *
 * Owner direction (2026-12-22): ONLY upgrades and fixes that directly affect
 * the poker engine wait for engine cutovers; everything else pushes, merges,
 * installs and publishes in order as it is ready.
 *
 * Since 2026-12-27 the rule is the other way round (engineObjectsChanged below): a
 * change waits only when it alters something the engine uses. 235 of the 316 changes
 * since December 22 would not have waited, against 71 under the lists of harmless
 * names, which stay as a second way in.
 *
 * This pure, zero-network, fail-closed module classifies whether a SQL
 * migration is strictly non-engine (does not touch any poker engine table,
 * RPC, schema-evidence function, maintenance/DDL guard, or cluster-wide DDL).
 *
 * It is mirrored identically in server/scripts/engine-release-installed-migrations.py
 * (engine_inert()), so:
 *   1. Migration merge window (scripts/ci/migration-merge-window.mjs) admits
 *      non-engine migrations immediately without waiting for an engine cycle.
 *   2. Merged migration dispatcher (scripts/ci/merged-migration-dispatch.mjs)
 *      dispatches non-engine migrations immediately (only avoiding the short
 *      :50-:03 / 03:50-04:10 active table break).
 *   3. Release freeze admission (scripts/ci/release-freeze-admission.mjs &
 *      apply-recorded-migration.mjs) admits non-engine migrations without
 *      waiting for the 3-hourly cutover hold or 23:45-04:15 nightly freeze.
 *   4. Backup Engine (server/scripts/engine-release-installed-migrations.py)
 *      leaves these migrations out as engine-inert so installing them never
 *      stales an in-flight Backup certificate or blocks a 3-hourly cutover.
 *
 * Pinned by tests/non-engine-migrations-skip-engine-cutover-wait.law.test.ts
 * (including JS/Python parity and a PREMISE check that server/src/** never
 * queries or calls any non-engine domain object).
 */

import { recordedSurface, RELEASE_MACHINERY, TABLE_OF_PLAY } from './engine-database-surface.mjs';

const SURFACE = recordedSurface();

// ── O33 literal-only horse-option whitelist registrations ────────────────────
const O33_OPTION = "'[A-Za-z][A-Za-z0-9]{0,62}'";
const O33_MIGRATION = "'[0-9]{14}_[a-z0-9]+(?:_[a-z0-9]+)*'";
const O33_CALLS = [
  new RegExp(
    `^SELECT public\\.fn_ca_horse_option_register\\(${O33_OPTION}, '(?:plain|style)', (?:true|false), '(?:none|on_shadow|shadow)', ${O33_MIGRATION}\\);$`
  ),
  new RegExp(
    `^SELECT public\\.fn_ca_horse_option_allow_shadow\\(${O33_OPTION}, '(?:on_shadow|shadow)', ${O33_MIGRATION}\\);$`
  ),
  new RegExp(
    `^SELECT public\\.fn_ca_horse_option_unlock\\(${O33_OPTION}, ARRAY\\[${O33_MIGRATION}(?:, ${O33_MIGRATION})*\\], ${O33_MIGRATION}\\);$`
  ),
  new RegExp(
    `^SELECT public\\.fn_ca_horse_option_unregister\\(${O33_OPTION}, ${O33_MIGRATION}\\);$`
  ),
];
const O33_LOCK_TIMEOUT = /^SET LOCAL lock_timeout = '[0-9]{1,3}s';$/;

// ── Wave B-2 table prefixes (handled with strict table-only rules) ───────────
export const WAVE_B2_NON_ENGINE_TABLE_RE =
  /^(?:training_[a-z][a-z0-9_]*|social_[a-z][a-z0-9_]*|ui_[a-z][a-z0-9_]*|cosmetic_[a-z][a-z0-9_]*|analytics_[a-z][a-z0-9_]*|club_announcements)$/;

// ── Verified non-engine application domains (2026-12-22) ─────────────────────
// Every prefix/name below is verified by law test to have ZERO references in
// non-test server/src/** (the poker engine).
export const NON_ENGINE_DOMAIN_PATTERNS = Object.freeze([
  // Browser-only UI namespace and lobby copy. Engine imports are checked by the parity law.
  /^fn_ui_[a-z][a-z0-9_]*$/,
  /^downline_lobby_messages$/,
  /^fn_(?:get|set)_downline_lobby_message$/,
  // Home Games / Commander
  /^commander_home_[a-z0-9_]+$/,
  /^home_game_[a-z0-9_]+$/,
  /^fn_home_game_[a-z0-9_]+$/,
  /^fn_enforce_home_game_[a-z0-9_]+$/,
  /^trg_home_game_[a-z0-9_]+$/,
  /^hg_[a-z0-9_]+$/,
  // Referrals & signup invites
  /^referrals?$/,
  /^referral_[a-z0-9_]+$/,
  /^fn_referral_[a-z0-9_]+$/,
  /^fn_ca_referral_[a-z0-9_]+$/,
  /^fn_claim_referral_[a-z0-9_]+$/,
  /^fn_settle_signup_referral$/,
  /^fn_club_invite_[a-z0-9_]+$/,
  /^club_invite_[a-z0-9_]+$/,
  /^signup_record_referrer$/,
  // Promo notice wording / marketing copy (never chip/wallet/entitlement custody)
  /^fn_ca_promo_emit_[a-z0-9_]*notice[a-z0-9_]*$/,
  /^fn_ca_promo_integrity_release_notice$/,
  /^fn_ca_promo_notice_[a-z0-9_]+$/,
  /^fn_ca_promo_refund_notice[a-z0-9_]*$/,
  /^fn_ca_promo_send_expiry_reminders$/,
  /^promo_notice_[a-z0-9_]+$/,
  /^promo_copy_[a-z0-9_]+$/,
  // Daily digest / metrics / VIP reporting
  /^fn_sp_daily_[a-z0-9_]+$/,
  /^sp_daily_[a-z0-9_]+$/,
  /^daily_digest_[a-z0-9_]+$/,
  /^daily_metrics_[a-z0-9_]+$/,
  /^vip_signup_promo_[a-z0-9_]+$/,
  /^vip_renewal[a-z0-9_]*$/,
  // Hub UI, content, missions, achievements, store, support, onboarding
  /^hub_[a-z0-9_]+$/,
  /^poker_news[a-z0-9_]*$/,
  /^daily_mission[a-z0-9_]*$/,
  /^user_mission[a-z0-9_]*$/,
  /^achievement_[a-z0-9_]+$/,
  /^store_[a-z0-9_]+$/,
  /^support_[a-z0-9_]+$/,
  /^help_[a-z0-9_]+$/,
  /^feedback_[a-z0-9_]+$/,
  /^faq_[a-z0-9_]+$/,
  /^banner_[a-z0-9_]+$/,
  /^newsletter_[a-z0-9_]+$/,
  /^onboarding_[a-z0-9_]+$/,
  /^marketing_[a-z0-9_]+$/,
  /^campaign_[a-z0-9_]+$/,
  // Which lane an alert is filed under (2026-12-26): read by the alert intake, never by the engine
  /^reliability_alert_classes$/,
  // Reports, offer cards and watch jobs (2026-12-27). Read from the live catalog: no
  // trigger, and no function outside this list uses them. A new user fails the law test.
  // ca_club_data_* is NOT here: weekly invoices read it. Nor are the alert tables.
  /^ca_player_stats_overview[a-z0-9_]*$/,
  /^fn_cashier_history_search_summary$/,
  /^fn_ca_mint_overview$/,
  /^fn_vip_funnel_report$/,
  /^vip_week_offers$/,
  /^fn_vip_week_offer_(?:due|show)$/,
  /^fn_vip_free_month_end$/,
  /^fn_list_my_post_targets$/,
  /^fn_my_club_welcome_messages$/,
  /^bus_event_log$/,
  /^fn_prune_bus_event_log$/,
  /^fn_ca_merged_migration_install_watch$/,
  /^ca_migration_hold_clears_at$/,
  /^fn_ca_cutover_readiness_watch$/,
  /^fn_ca_cron_result_is_a_finding$/,
]);

// Engine/money/maintenance/gameplay tokens that NEVER qualify as non-engine.
const ENGINE_DENY_TOKEN_RE =
  /(?:^|_)(?:hands?|tables?|tournaments?|chips?|wallets?|escrows?|ledgers?|seats?|horses?|rakes?|rakebacks?|diamonds?|unions?|lightning|bbj|blinds?|pots?|cashouts?|payouts?|buyins?|rebuys?|addons?|maintenance|engine_releases?|release_control|clubs|club_members|profiles?|notifications?|engine|anti_cheat|daemon_state|settlement_idempotency|cash_games?|cash_seats?|cash_players?|spin_|gto_)(?:_|$)/i;

// Global / cluster / DDL-guard / schema-evidence constructs that ALWAYS
// require engine cutover coordination.
const GLOBAL_FORBIDDEN_RE =
  /\b(?:EVENT\s+TRIGGER|ALTER\s+(?:SYSTEM|DATABASE|ROLE|USER)|CREATE\s+(?:ROLE|USER|EXTENSION|PUBLICATION|SUBSCRIPTION)|DROP\s+(?:EXTENSION|PUBLICATION|SUBSCRIPTION)|ALTER\s+(?:EXTENSION|PUBLICATION|SUBSCRIPTION)|supabase_migrations|engine_maintenance_|maintenance_breaks|fn_ca_break_window_|fn_ca_release_freeze_|fn_ca_installed_migration_|fn_engine_recovery_|fn_ca_guarantee_funding|fn_ca_guarantee_house_supplements|fn_ca_fund_union_guarantee_promo_locked|fn_tournament_late_registration_open|fn_register_horse_for_tournament|weekly_payout_next_round|pg_terminate_backend|pg_cancel_backend|pg_sleep|credit_chips|settle_hand|settle_tournament)\b/i;

const WINDOW_OR_SUPERSEDED_RE = /^--\s*(?:@install-window:|SUPERSEDED BY\b)/im;

function isO33HorseOptionRegisterInert(text) {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('--'));
  if (lines.length < 3 || lines[0] !== 'BEGIN;' || lines[lines.length - 1] !== 'COMMIT;') {
    return false;
  }
  let calls = 0;
  for (const line of lines.slice(1, -1)) {
    if (O33_CALLS.some((p) => p.test(line))) {
      calls += 1;
    } else if (!O33_LOCK_TIMEOUT.test(line)) {
      return false;
    }
  }
  return calls > 0;
}

/**
 * Strip comments, single-quoted strings, and dollar-quoted bodies (e.g.
 * $$...$$ or $fn$...$fn$) so top-level DDL/DML statements can be parsed
 * cleanly without false matches inside comments or function bodies.
 */
function stripBodiesAndSplitTopLevel(text) {
  const stmts = [];
  let buf = '';
  let i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    // Line comment
    if (ch === '-' && i + 1 < n && text[i + 1] === '-') {
      while (i < n && text[i] !== '\n') i += 1;
      buf += ' ';
      continue;
    }
    // Block comment
    if (ch === '/' && i + 1 < n && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end < 0) return null;
      i = end + 2;
      buf += ' ';
      continue;
    }
    // Single-quoted string
    if (ch === "'") {
      i += 1;
      while (i < n) {
        if (text[i] === "'") {
          if (i + 1 < n && text[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      buf += ' __STR__ ';
      continue;
    }
    // Dollar-quoted string ($tag$...$tag$)
    if (ch === '$') {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(text.slice(i));
      if (m) {
        const tag = m[0];
        const end = text.indexOf(tag, i + tag.length);
        if (end < 0) return null;
        i = end + tag.length;
        buf += ' __DOLLAR__ ';
        continue;
      }
    }
    if (ch === ';') {
      const s = buf.replace(/\s+/g, ' ').trim();
      buf = '';
      if (s) stmts.push(s);
      i += 1;
      continue;
    }
    buf += ch;
    i += 1;
  }
  const tail = buf.replace(/\s+/g, ' ').trim();
  if (tail) stmts.push(tail);
  return stmts;
}

function parseQualifiedName(raw) {
  const clean = raw.replace(/"/g, '').trim().toLowerCase();
  const parts = clean.split('.');
  if (parts.length === 1) return { schema: 'public', name: parts[0] };
  if (parts.length === 2) return { schema: parts[0], name: parts[1] };
  return null;
}

function isAllowedNonEngineDomainObject(schema, name) {
  if (schema !== 'public' && schema !== 'smarter_private') return false;
  if (ENGINE_DENY_TOKEN_RE.test(name)) return false;
  return NON_ENGINE_DOMAIN_PATTERNS.some((re) => re.test(name));
}

function isAllowedWaveB2Object(schema, name) {
  if (schema !== 'public') return false;
  if (ENGINE_DENY_TOKEN_RE.test(name)) return false;
  return WAVE_B2_NON_ENGINE_TABLE_RE.test(name);
}

const TARGET_PATTERNS = [
  /^CREATE\s+(?:OR\s+REPLACE\s+)?(?:TEMP\s+|TEMPORARY\s+)?(?:UNLOGGED\s+)?(?:MATERIALIZED\s+)?(?:TABLE|VIEW)\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z0-9_."]+)/i,
  /^ALTER\s+(?:MATERIALIZED\s+)?(?:TABLE|VIEW)\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?([a-zA-Z0-9_."]+)/i,
  /^DROP\s+(?:MATERIALIZED\s+)?(?:TABLE|VIEW)\s+(?:IF\s+EXISTS\s+)?([a-zA-Z0-9_."]+)/i,
  /^CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(?:[a-zA-Z0-9_."]+\s+)?ON\s+(?:ONLY\s+)?([a-zA-Z0-9_."]+)/i,
  /^CREATE\s+(?:OR\s+REPLACE\s+)?(?:CONSTRAINT\s+)?TRIGGER\s+[a-zA-Z0-9_."]+\s+[\s\S]*?\bON\s+([a-zA-Z0-9_."]+)/i,
  /^DROP\s+TRIGGER\s+(?:IF\s+EXISTS\s+)?[a-zA-Z0-9_."]+\s+ON\s+([a-zA-Z0-9_."]+)/i,
  /^(?:CREATE|ALTER|DROP)\s+POLICY\s+(?:IF\s+EXISTS\s+)?[a-zA-Z0-9_."]+\s+ON\s+([a-zA-Z0-9_."]+)/i,
  /^CREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE)\s+([a-zA-Z0-9_."]+)\s*\(/i,
  /^(?:ALTER|DROP)\s+(?:FUNCTION|PROCEDURE)\s+(?:IF\s+EXISTS\s+)?([a-zA-Z0-9_."]+)\s*\(/i,
  /^INSERT\s+INTO\s+([a-zA-Z0-9_."]+)/i,
  /^UPDATE\s+(?:ONLY\s+)?([a-zA-Z0-9_."]+)/i,
  /^DELETE\s+FROM\s+(?:ONLY\s+)?([a-zA-Z0-9_."]+)/i,
  /^COMMENT\s+ON\s+(?:TABLE|VIEW|INDEX|FUNCTION|TRIGGER)\s+([a-zA-Z0-9_."]+)/i,
  /^COMMENT\s+ON\s+COLUMN\s+([a-zA-Z0-9_."]+)\.[a-zA-Z0-9_"]+/i,
  /^(?:GRANT|REVOKE)\s+[\s\S]*?\bON\s+(?:FUNCTION|PROCEDURE|TABLE)?\s*([a-zA-Z0-9_."]+)/i,
];

// ── A change that touches nothing the engine uses (2026-12-27, owner order) ───
// Dan: the wait is "ONLY FOR THE ENGINE CUT OVER ... REMOVE THE RESTRICTIONS FOR
// NORMAL CLUB ARENA MERGES THAT DO NOT TOUCH THE POKER ENGINE". The lists above say
// what is known to be harmless; this says what is known to be the engine's, and
// everything else is free. engine-database-surface.mjs reads the list from the code.
// Mirrored by _is_outside_the_engine() in engine-release-installed-migrations.py.
const OBJECT_KIND = '(?:TABLE|VIEW|MATERIALIZED\\s+VIEW|FUNCTION|PROCEDURE|SEQUENCE|TYPE|DOMAIN)';
const IDENT = '((?:"?\\w+"?\\.)?"?\\w+"?)';
const OUTSIDE_TARGETS = [
  new RegExp(
    `^(?:CREATE|ALTER|DROP)\\s+(?:OR\\s+REPLACE\\s+)?(?:TEMP\\s+|TEMPORARY\\s+)?(?:UNLOGGED\\s+)?${OBJECT_KIND}\\s+(?:IF\\s+(?:NOT\\s+)?EXISTS\\s+)?(?:ONLY\\s+)?${IDENT}`,
    'i'
  ),
  new RegExp(
    `^CREATE\\s+(?:UNIQUE\\s+)?INDEX\\s+(?:CONCURRENTLY\\s+)?(?:IF\\s+NOT\\s+EXISTS\\s+)?(?:"?\\w+"?\\s+)?ON\\s+(?:ONLY\\s+)?${IDENT}`,
    'i'
  ),
  new RegExp(
    `^(?:CREATE|ALTER|DROP)\\s+(?:OR\\s+REPLACE\\s+)?(?:CONSTRAINT\\s+)?(?:TRIGGER|POLICY)\\s+(?:IF\\s+EXISTS\\s+)?(?:"[^"]+"|\\w+)\\s[^;]*?\\bON\\s+${IDENT}`,
    'i'
  ),
  new RegExp(
    `^COMMENT\\s+ON\\s+(?:${OBJECT_KIND}|COLUMN|INDEX|TRIGGER\\s+\\w+\\s+ON|POLICY\\s+(?:"[^"]+"|\\w+)\\s+ON|CONSTRAINT\\s+\\w+\\s+ON)\\s+${IDENT}`,
    'i'
  ),
];
/** Rows and settings of one transaction: no object of the database changes. */
const ROWS_ONLY =
  /^(?:BEGIN|COMMIT|START\s+TRANSACTION|SET\s+(?:LOCAL\s+)?(?:lock_timeout|statement_timeout|search_path|timezone|ca\.\w+)\b|SET\s+CONSTRAINTS|SELECT|INSERT|UPDATE|DELETE|WITH|NOTIFY|ANALYZE)\b/i;
const LINKED = new RegExp(`\\bREFERENCES\\s+${IDENT}`, 'gi');
/** Rows are not part of an engine release, but these rows are the engine's own switches. */
const HORSE_SETTINGS = /\b(?:fn_ca_horse_option_|ca_horse_)\w*/i;
const BLOCK = /^DO\b/i;
/**
 * A block that writes objects by itself; EXECUTE ON / FUNCTION is a grant or a trigger. CREATE,
 * ALTER and DROP count only before a kind of object: on 2026-12-28 two players' 90.00 waited
 * hours because an alert's sentence said "the jackpot drop already taken".
 */
const WRITES_OBJECTS =
  /\bEXECUTE\b(?!\s+(?:ON|FUNCTION|PROCEDURE)\b)|\b(?:CREATE|ALTER|DROP)\s+(?:OR\s+REPLACE|TEMP|TEMPORARY|UNLOGGED|UNIQUE|MATERIALIZED|CONSTRAINT|RECURSIVE|GLOBAL|LOCAL|TABLE|VIEW|INDEX|FUNCTION|PROCEDURE|ROUTINE|AGGREGATE|TRIGGER|EVENT|POLICY|RULE|SEQUENCE|TYPE|DOMAIN|SCHEMA|ROLE|USER|GROUP|EXTENSION|PUBLICATION|SUBSCRIPTION|DATABASE|SYSTEM|DEFAULT|STATISTICS|COLLATION|CONVERSION|CAST|OPERATOR|SERVER|FOREIGN|LANGUAGE|TRUSTED|TRANSFORM|TABLESPACE|TEXT|ACCESS|OWNED|LARGE)\b|\b(?:GRANT|REVOKE|TRUNCATE)\s/i;

/** A block that finds its objects by a pattern names none of them. */
const FINDS_BY_PATTERN = /(?:\bLIKE\b|\bSIMILAR\s+TO\b|~)/i;
const CATALOG =
  /\b(?:pg_proc|pg_class|pg_tables|pg_views|pg_trigger|pg_policies|information_schema)\b/i;
/** Names a block can write: a quoted name on its own ('public.f(uuid)', 'f'), or the target of a command. */
const NAMED_IN_BLOCK =
  /'\s*"?(?:(?:public|smarter_private)"?\.)?"?([a-z_]\w*)"?\s*(?=['(,])|\b(?:TABLE|VIEW|FUNCTION|PROCEDURE|SEQUENCE|TYPE|ON|EXISTS|ONLY)\s+"?(?:(?:public|smarter_private)"?\.)?"?([a-z_]\w*)"?/gi;

/** Only names in a quoted text: 'public.f(uuid)', 'f', 'a, b'. */
const ONLY_NAMES = /^[\w\s.,"()[\]]*$/;
/** What is read from a function's own definition, through any number of replace() calls. */
const FROM_A_DEFINITION =
  /^(?:(?:regexp_)?replace\s*\(\s*)*(?:pg_get_functiondef\s*\(|(\w+)\s*(?:$|[,;)]))/i;

/**
 * A block that rewrites functions holds their old and new text. That text goes into the function,
 * as a CREATE FUNCTION's body does, and is no command of the block: #15295 waited for a rule it
 * writes about pg_proc, #15392 for a key named engine_ms. True only when everything the block
 * executes is a definition read with pg_get_functiondef() and changed by replace().
 */
function rewritesDefinitions(statements) {
  const code = statements.join(' ; ');
  const executed = [
    ...code.matchAll(/\bEXECUTE\b\s*(?!\s*(?:ON|FUNCTION|PROCEDURE)\b)([^;]*)/gi),
  ].map((m) => m[1].trim());
  if (!executed.length || !/\bpg_get_functiondef\s*\(/i.test(code)) return false;
  const seen = new Set();
  const fromADefinition = (text) => {
    if (/\b(?:INTO|USING)\b/i.test(text)) return false;
    const found = FROM_A_DEFINITION.exec(text);
    if (!found) return false;
    const variable = found[1];
    if (!variable || seen.has(variable.toLowerCase())) return true;
    seen.add(variable.toLowerCase());
    if (new RegExp(`\\bINTO\\b[^;]*\\b${variable}\\b`, 'i').test(code)) return false;
    const given = [
      ...code.matchAll(
        new RegExp(
          `\\b${variable}\\s+(?:CONSTANT\\s+)?text\\s*(?::=|DEFAULT\\b|=)\\s*([^;]*)|\\b${variable}\\s*:=\\s*([^;]*)`,
          'gi'
        )
      ),
    ].map((m) => (m[1] ?? m[2]).trim());
    return given.length > 0 && given.every(fromADefinition);
  };
  return executed.every(fromADefinition);
}

/** The part of a block that can do something: all of it, or, in a rewrite, all but the text it moves. */
function commandsOf(block) {
  const parts = statementsWithTexts(block);
  if (!parts || !rewritesDefinitions(parts.map(([stmt]) => stmt))) return block;
  return parts
    .map(([stmt, , texts]) => {
      const kept = texts.filter((text) => ONLY_NAMES.test(text) || WRITES_OBJECTS.test(text));
      return [stmt, ...kept.map((text) => `'${text}'`)].join('\n');
    })
    .join(';\n');
}

/** `[[statement, its quoted texts, the same as a list], ...]`, or null when the file cannot be read as SQL. */
function statementsWithTexts(text) {
  const out = [];
  let buf = '';
  let texts = [];
  let i = 0;
  const push = () => {
    const s = buf.replace(/\s+/g, ' ').trim();
    if (s) out.push([s, texts.join('\n'), texts]);
    buf = '';
    texts = [];
  };
  while (i < text.length) {
    if (text.startsWith('--', i)) {
      const end = text.indexOf('\n', i);
      i = end < 0 ? text.length : end;
      buf += ' ';
    } else if (text.startsWith('/*', i)) {
      const end = text.indexOf('*/', i + 2);
      if (end < 0) return null;
      i = end + 2;
      buf += ' ';
    } else if (text[i] === "'") {
      // A quote read wrongly could hide a command: E'..' has its own escapes, U&'..' is refused.
      if (/U&$/i.test(buf)) return null;
      const escapes = /(?:^|\W)E$/i.test(buf);
      let end = i + 1;
      for (;;) {
        if (escapes)
          while (end < text.length && text[end] !== "'") end += text[end] === '\\' ? 2 : 1;
        else end = text.indexOf("'", end);
        if (end < 0 || end >= text.length) return null;
        if (text[end + 1] !== "'") break;
        if (!escapes && text[end - 1] === '\\') return null;
        end += 2;
      }
      texts.push(text.slice(i + 1, end));
      i = end + 1;
      buf += ' __STR__ ';
    } else if (text[i] === '$') {
      const tag = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(text.slice(i, i + 80))?.[0];
      if (!tag) {
        buf += '$';
        i += 1;
        continue;
      }
      const end = text.indexOf(tag, i + tag.length);
      if (end < 0) return null;
      texts.push(text.slice(i + tag.length, end).replace(/--[^\n]*/g, ' '));
      i = end + tag.length;
      buf += ' __DOLLAR__ ';
    } else if (text[i] === ';') {
      push();
      i += 1;
    } else {
      buf += text[i];
      i += 1;
    }
  }
  push();
  return out;
}

/** The names of the engine's that `sql` changes; `['?']` when a statement cannot be judged. */
export function engineObjectsChanged(sql, surface = SURFACE) {
  if (!surface) return ['?'];
  const statements = statementsWithTexts(sql);
  if (!statements?.length) return ['?'];
  const touched = new Set();
  const judge = (raw) => {
    const parts = raw.replace(/"/g, '').toLowerCase().split('.');
    const schema = parts.length > 1 ? parts[0] : 'public';
    if (schema === 'pg_temp') return;
    const name = parts.at(-1);
    if (schema !== 'public' && schema !== 'smarter_private') touched.add('?');
    else if (surface.has(name) || RELEASE_MACHINERY.test(name)) touched.add(name);
  };
  // What a block writes is only known from its text, or from the texts handed to a helper.
  const blocks = [];
  let helper = false;
  for (const [stmt, texts] of statements) {
    if (
      /\b(?:SET\s+SCHEMA|INHERITS?|(?:ATTACH|DETACH)\s+PARTITION)\b/i.test(stmt) ||
      GLOBAL_FORBIDDEN_RE.test(stmt)
    )
      return ['?'];
    if (BLOCK.test(stmt)) {
      blocks.push(texts);
      continue;
    }
    if (ROWS_ONLY.test(stmt)) {
      const setting = HORSE_SETTINGS.exec(stmt)?.[0];
      if (setting) touched.add(setting.toLowerCase());
      if (/\bpg_temp\s*\./i.test(stmt)) blocks.push(`pg_temp. '${texts.split('\n').join("' '")}'`);
      continue;
    }
    if (/^(?:GRANT|REVOKE)\b/i.test(stmt)) {
      const list =
        /\bON\s+(?:ALL\b|SCHEMA\b|(?:FUNCTION|PROCEDURE|TABLE|SEQUENCE)\s+)?(.*?)\s+(?:TO|FROM)\s/i.exec(
          stmt
        );
      if (!list?.[1] || /\bON\s+(?:ALL|SCHEMA)\b/i.test(stmt)) return ['?'];
      for (const part of list[1].replace(/\([^)]*\)/g, '').split(',')) judge(part.trim());
      continue;
    }
    const target = OUTSIDE_TARGETS.map((pattern) => pattern.exec(stmt)?.[1]).find(Boolean);
    if (!target) return ['?'];
    if (/^COMMENT\s+ON\s+COLUMN\b/i.test(stmt)) {
      const column = /^COMMENT\s+ON\s+COLUMN\s+([\w".]+)/i.exec(stmt)[1].split('.');
      judge(column.slice(0, -1).join('.'));
      continue;
    }
    judge(target);
    // A new name, and a link that puts a rule on a table of play, change that table too.
    const renamed = /\bRENAME\s+TO\s+("?\w+"?)/i.exec(stmt)?.[1];
    if (renamed) judge(renamed);
    for (const [, linked] of stmt.matchAll(LINKED)) {
      const name = linked.replace(/"/g, '').toLowerCase().split('.').at(-1);
      if (TABLE_OF_PLAY.test(name)) touched.add(name);
    }
    if (/^"?pg_temp"?\./i.test(target)) {
      if (WRITES_OBJECTS.test(texts)) helper = true;
    }
  }
  for (const block of blocks.map(commandsOf)) {
    if (!WRITES_OBJECTS.test(block) && !(helper && /\bpg_temp\s*\./i.test(block))) continue;
    if (GLOBAL_FORBIDDEN_RE.test(block)) touched.add('?');
    if (CATALOG.test(block) && FINDS_BY_PATTERN.test(block)) touched.add('?');
    for (const found of block.matchAll(NAMED_IN_BLOCK)) {
      const name = (found[1] ?? found[2]).toLowerCase();
      // A bare quoted word can be a key or a sentence's first word; 'f(' and TABLE f are names.
      const isAName = found[2] || block[found.index + found[0].length] === '(';
      if (surface.has(name) || (isAName && RELEASE_MACHINERY.test(name))) touched.add(name);
    }
  }
  return [...touched].sort();
}

const FRAME_OR_PROBE_RE =
  /^(?:BEGIN|COMMIT|START\s+TRANSACTION|SET\s+LOCAL\s+lock_timeout\s*=|SET\s+LOCAL\s+statement_timeout\s*=|DO\s+(?:LANGUAGE\s+\S+\s+)?__DOLLAR__|DO\s+__STR__)/i;

const PG_GET_FUNCDEF_RE =
  /pg_get_functiondef\(\s*'([a-zA-Z0-9_."]+)\s*\([^']*\)'::regprocedure\s*\)/gi;

/**
 * Check if `sql` is a safe `pg_temp.replace_once` function-patch migration
 * where every `pg_get_functiondef('<fn>(...)'::regprocedure)` target is a
 * verified non-engine domain function (e.g. Daily Digest rollups).
 */
function nonEngineFunctionPatchTargets(sql) {
  if (!/\bpg_temp\.replace_once\b/i.test(sql)) return 0;
  const targets = [];
  for (const m of sql.matchAll(PG_GET_FUNCDEF_RE)) {
    const q = parseQualifiedName(m[1]);
    if (!q || !isAllowedNonEngineDomainObject(q.schema, q.name)) return -1;
    targets.push(q);
  }
  return targets.length;
}

/**
 * True ONLY when every top-level DDL/DML target in `sql` is verified to be
 * outside the poker engine (O33 whitelist, Wave B-2 non-engine tables, or
 * verified non-engine application domains). Fails closed on any unknown or
 * engine-touching statement.
 */
export function isNonEngineMigration(sql) {
  if (typeof sql !== 'string' || !sql.trim() || sql.includes('\x00')) return false;
  if (WINDOW_OR_SUPERSEDED_RE.test(sql)) return false;
  if (engineObjectsChanged(sql).length === 0) return true;
  if (GLOBAL_FORBIDDEN_RE.test(sql)) return false;

  // New UI RPCs are admitted only for isolated, static reads.
  if (
    /\bfn_ui_/i.test(sql) &&
    /\b(?:insert|update|delete|merge|truncate|alter|drop|execute(?!\s+on)|call|perform|copy|trigger)\b|\b(?:public|smarter_private)\s*\.\s*"?(?!fn_ui_)[a-z_]/i.test(
      sql
    )
  )
    return false;

  if (isO33HorseOptionRegisterInert(sql)) return true;

  const stmts = stripBodiesAndSplitTopLevel(sql);
  if (!stmts || stmts.length === 0) return false;

  let nonEngineTargets = 0;
  let sawWaveB2 = false;
  let sawDomain = false;
  let sawPgTemp = false;

  for (const stmt of stmts) {
    if (FRAME_OR_PROBE_RE.test(stmt)) continue;

    // Reject structural table-inheritance / schema-move / partition attachment
    if (/\b(?:SET\s+SCHEMA|INHERITS?|ATTACH\s+PARTITION|DETACH\s+PARTITION)\b/i.test(stmt)) {
      return false;
    }

    let matched = null;
    for (const pat of TARGET_PATTERNS) {
      const m = pat.exec(stmt);
      if (m) {
        matched = m[1];
        break;
      }
    }
    if (!matched) return false;

    const q = parseQualifiedName(matched);
    if (!q) return false;

    // Temporary migration helper functions/tables (e.g. pg_temp.replace_once)
    if (q.schema === 'pg_temp') {
      sawPgTemp = true;
      continue;
    }

    if (isAllowedNonEngineDomainObject(q.schema, q.name)) {
      sawDomain = true;
      nonEngineTargets += 1;
      continue;
    }
    if (isAllowedWaveB2Object(q.schema, q.name)) {
      // Keep Wave B-2 strict: no functions/triggers/drops/grants on Wave B-2 prefixes
      if (
        /^(?:CREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE|TRIGGER)|DROP\b|GRANT\b|REVOKE\b)/i.test(
          stmt
        )
      ) {
        return false;
      }
      sawWaveB2 = true;
      nonEngineTargets += 1;
      continue;
    }
    return false;
  }

  if (nonEngineTargets === 0 && sawPgTemp) {
    const patchCount = nonEngineFunctionPatchTargets(sql);
    if (patchCount > 0) {
      nonEngineTargets += patchCount;
      sawDomain = true;
    }
  }

  // Inline report edits have no top-level DDL target. Only admit a checked
  // read-only report rewrite, never an arbitrary DO or a second writer.
  if (!nonEngineTargets && !sawPgTemp && isReportRewrite(sql)) return true;
  return nonEngineTargets > 0 && (sawDomain || sawWaveB2);
}

function isReportRewrite(sql) {
  const body = sql.replace(/--[^\n]*/g, '');
  const reads = [...body.matchAll(PG_GET_FUNCDEF_RE)];
  if (reads.length < 2 || reads.some((m) => m[1] !== 'public.fn_sp_digest_promo_chips'))
    return false;
  if (
    /\b(?:insert|delete|update|merge|truncate|alter|drop|create|grant|revoke|copy|call|perform\s+(?!set_config\b))\b/i.test(
      body
    )
  )
    return false;
  const writes = body.match(/\bexecute\b/gi) ?? [];
  return (
    writes.length === 1 &&
    /\bEXECUTE\s+v_def\s*;/i.test(body) &&
    /v_def\s*:=\s*pg_get_functiondef\(/i.test(body) &&
    /v_def\s*:=\s*replace\(v_def,/i.test(body) &&
    /md5\(pg_get_functiondef\(r\.signature::regprocedure\)\)/i.test(body)
  );
}
