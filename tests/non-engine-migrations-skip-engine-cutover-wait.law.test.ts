/**
 * LAW: NON-ENGINE MIGRATIONS DO NOT WAIT FOR ENGINE CUTOVERS (2026-12-22, owner direction).
 *
 * Owner direction (2026-12-22): ONLY upgrades and fixes that directly affect
 * the poker engine wait for engine cutovers; everything else pushes, merges,
 * installs and publishes in order as it is ready.
 *
 * Pins all four layers + JS/Python parity + zero-engine-reference premise:
 *   1. PREMISE: No non-test file in server/src/** queries (.from) or calls (.rpc)
 *      any object in NON_ENGINE_DOMAIN_PATTERNS.
 *   2. PARITY: scripts/ci/non-engine-migration.mjs and
 *      server/scripts/engine-release-installed-migrations.py (engine_inert) agree
 *      on every non-engine domain case and every engine/ambiguous/attack case.
 *   3. MERGE GATE: migration-merge-window.mjs returns success immediately for
 *      non-engine migration PRs inside both 3-hourly holds and nightly freezes,
 *      while still holding engine-affecting migrations and release controls.
 *   4. DISPATCHER: merged-migration-dispatch.mjs dispatches non-engine
 *      migrations immediately inside 3-hourly holds and nightly freezes (while
 *      still avoiding the active :50-:03 / 03:50-04:10 live table break).
 *   5. APPLIER: release-freeze-admission.mjs admits nonEngine=true immediately
 *      inside 3-hourly holds and nightly freezes, and apply-recorded-migration.mjs
 *      wires isNonEngineMigration(sql) into both call sites.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  NEVER_WAITS,
  handSaveFunctions,
  newInAHandSave,
  readSurface,
  recordedSurface,
} from '../scripts/ci/engine-database-surface.mjs';
import {
  NON_ENGINE_DOMAIN_PATTERNS,
  engineObjectsChanged,
  isNonEngineMigration,
} from '../scripts/ci/non-engine-migration.mjs';
import { mergeWindowVerdict, ordinaryMigrations } from '../scripts/ci/migration-merge-window.mjs';
import { admissibleAt, planDispatch } from '../scripts/ci/merged-migration-dispatch.mjs';
import { releaseFreezeAdmission } from '../scripts/ci/release-freeze-admission.mjs';
import { shouldHoldMigrationForBackupExport } from '../scripts/ci/backup-export-holds-installs.mjs';
import { pendingOlderFiles } from '../scripts/ci/install-older-merged-first.mjs';
import { windowVerdict } from '../scripts/ci/merge-window-watch.mjs';

const ROOT = resolve(__dirname, '..');
const PY_HELPER = join(ROOT, 'server/scripts/engine-release-installed-migrations.py');
const at = (iso: string) => Date.parse(iso);

function walkTs(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name !== 'node_modules' && name !== '__tests__') walkTs(full, out);
    } else if (/\.(ts|js|mjs|cjs)$/.test(name) && !/\.test\.|\.spec\./.test(name)) {
      out.push(full);
    }
  }
  return out;
}

function classifyPython(texts: string[]): boolean[] {
  const py = [
    'import importlib.util, json, sys',
    `spec = importlib.util.spec_from_file_location('m', ${JSON.stringify(PY_HELPER)})`,
    'm = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)',
    'print(json.dumps([m.engine_inert(t) for t in json.load(sys.stdin)]))',
  ].join('\n');
  const res = spawnSync('python3', ['-B', '-c', py], {
    input: JSON.stringify(texts),
    encoding: 'utf8',
  });
  expect(res.status, res.stderr).toBe(0);
  return JSON.parse(res.stdout) as boolean[];
}

const REPORT_PATCH = `
DO $report$
BEGIN
  v_def := pg_get_functiondef('public.fn_sp_digest_promo_chips(date)'::regprocedure);
  v_def := replace(v_def, v_old, v_new);
  EXECUTE v_def;
  v_def := pg_get_functiondef('public.fn_sp_digest_promo_chips(date)'::regprocedure);
  IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
    RAISE EXCEPTION 'wrong report';
  END IF;
END $report$;
`;

const NON_ENGINE_CASES: Record<string, string> = {
  'client-only downline copy': `
CREATE TABLE smarter_private.downline_lobby_messages (message text);
ALTER TABLE smarter_private.downline_lobby_messages ENABLE ROW LEVEL SECURITY;
CREATE FUNCTION public.fn_get_downline_lobby_message(uuid) RETURNS text LANGUAGE sql AS $$ SELECT 'Hello' $$;
CREATE FUNCTION public.fn_set_downline_lobby_message(uuid,text) RETURNS void LANGUAGE sql AS $$ DELETE FROM smarter_private.downline_lobby_messages WHERE false $$;
GRANT EXECUTE ON FUNCTION public.fn_get_downline_lobby_message(uuid) TO authenticated;
`,
  'future UI function':
    'CREATE FUNCTION public.fn_ui_read_preferences() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;',
  'checked inline digest rewrite': REPORT_PATCH,
  'an alert is given its class, and the file proves it': `
BEGIN;
SET LOCAL lock_timeout = '3s';
INSERT INTO smarter_private.reliability_alert_classes (priority, alertname_pattern, incident_class)
SELECT 100, 'SomethingNew', 'table_liveness'
 WHERE NOT EXISTS (SELECT 1 FROM smarter_private.reliability_alert_classes WHERE alertname_pattern = 'SomethingNew');
DO $prove$ BEGIN PERFORM smarter_private.reliability_classify('alertmanager', 'SomethingNew', 'warning', false); END $prove$;
COMMIT;
`,
  'Home Games review stars + recap function + probe': `
BEGIN;
SET LOCAL lock_timeout = '3s';
ALTER TABLE public.commander_home_game_reviews ADD COLUMN IF NOT EXISTS game_quality SMALLINT;
CREATE OR REPLACE FUNCTION public.fn_home_game_recap_prompt() RETURNS void LANGUAGE plpgsql AS $$
BEGIN NULL; END;
$$;
CREATE OR REPLACE FUNCTION public.fn_enforce_home_game_reviews_edit_integrity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RETURN NEW; END;
$$;
DO $probe$ BEGIN PERFORM public.fn_home_game_recap_prompt(); END $probe$;
COMMIT;
`,
  'Referrals signup settlement function + revoke + probe': `
BEGIN;
SET LOCAL lock_timeout = '3s';
CREATE OR REPLACE FUNCTION smarter_private.referral_settle_if_waiting(p_user_id uuid) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN RETURN false; END;
$$;
REVOKE ALL ON FUNCTION smarter_private.referral_settle_if_waiting(uuid) FROM PUBLIC;
DO $probe$ BEGIN PERFORM smarter_private.referral_settle_if_waiting(gen_random_uuid()); END $probe$;
COMMIT;
`,
  'Promo refund and integrity release notice wording': `
BEGIN;
SET LOCAL lock_timeout = '3s';
CREATE OR REPLACE FUNCTION public.fn_ca_promo_emit_refund_notice(p_id uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN NULL; END;
$$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_integrity_release_notice() RETURNS void LANGUAGE plpgsql AS $$
BEGIN NULL; END;
$$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_notice_support_override(p_grant uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN NULL; END;
$$;
REVOKE ALL ON FUNCTION public.fn_ca_promo_emit_refund_notice(uuid) FROM PUBLIC;
COMMIT;
`,
  'Daily digest metrics compute function': `
BEGIN;
SET LOCAL lock_timeout = '3s';
CREATE OR REPLACE FUNCTION public.fn_sp_daily_metrics_compute(p_day date) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN RETURN '{}'::jsonb; END;
$$;
UPDATE public.sp_daily_metrics SET updated_at = now() WHERE day = CURRENT_DATE;
COMMIT;
`,
  'Home game direct write guard triggers': `
BEGIN;
CREATE FUNCTION public.hg_direct_member_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END; $$;
CREATE TRIGGER aa_hg_direct_write BEFORE INSERT ON public.commander_home_members FOR EACH ROW EXECUTE FUNCTION public.hg_direct_member_insert();
COMMIT;
`,
  'Wave B-2 UI table': `
BEGIN;
SET LOCAL lock_timeout = '3s';
CREATE TABLE IF NOT EXISTS public.ui_feature_flags (slug TEXT PRIMARY KEY);
COMMIT;
`,
  'Daily digest pg_temp.replace_once patch': `
BEGIN;
CREATE FUNCTION pg_temp.replace_once(src text, needle text, replacement text, label text) RETURNS text LANGUAGE plpgsql AS $$ BEGIN RETURN src; END; $$;
DO $metrics$
DECLARE s text := pg_get_functiondef('public.fn_sp_daily_metrics_compute(date)'::regprocedure);
BEGIN EXECUTE s; END;
$metrics$;
DO $digest$
DECLARE s text := pg_get_functiondef('public.fn_sp_daily_digest(date,boolean)'::regprocedure);
BEGIN EXECUTE s; END;
$digest$;
COMMIT;
`,
  'a stats report the screens read': `
BEGIN;
CREATE OR REPLACE FUNCTION public.ca_player_stats_overview_separated(p_user uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
COMMIT;
`,
  'the offer card after a free week': `
CREATE TABLE public.vip_week_offers (user_id uuid PRIMARY KEY);
CREATE FUNCTION public.fn_vip_week_offer_due() RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
`,
  'a job that watches installs': `
CREATE OR REPLACE FUNCTION public.fn_ca_merged_migration_install_watch() RETURNS void LANGUAGE plpgsql AS $$ BEGIN NULL; END; $$;
`,
  'O33 horse option register': `
BEGIN;
SET LOCAL lock_timeout = '3s';
SELECT public.fn_ca_horse_option_register('testOptionName', 'plain', false, 'none', '20261222000000_test_option');
COMMIT;
`,
  'O33 horse option unregister': `
BEGIN;
SET LOCAL lock_timeout = '3s';
SELECT public.fn_ca_horse_option_unregister('testOptionName', '20261228171104_horse_option_unregister_two_retired');
COMMIT;
`,
};

/** The rule until December 27 held all of these: nothing here is the engine's. */
const OUTSIDE_CASES: Record<string, string> = {
  'an alert class beside a change to how alerts are taken in': `
BEGIN;
INSERT INTO smarter_private.reliability_alert_classes (priority) VALUES (1);
CREATE OR REPLACE FUNCTION smarter_private.reliability_classify(p text) RETURNS text LANGUAGE sql AS $$ SELECT p $$;
COMMIT;
`,
  'a screen function with chips in its name':
    'CREATE FUNCTION public.fn_ui_move_chips() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;',
  'generic SELECT 1': 'BEGIN;\nSELECT 1;\nCOMMIT;\n',
  'standalone DO block': 'DO $$ BEGIN PERFORM 1; END $$;',
  'unknown public table': 'CREATE TABLE IF NOT EXISTS public.mystery_table (id INT);',
  'club figures the weekly invoices read':
    'CREATE OR REPLACE FUNCTION public.ca_club_data_screen(p uuid) RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;',
  'the alert table the money checks write':
    'ALTER TABLE public.operational_alert_events ADD COLUMN x int;',
  'digest plus a write inside its block': REPORT_PATCH.replace(
    'EXECUTE',
    'DELETE FROM public.tables; EXECUTE'
  ),
  // PR #14916 (2026-12-28) was told to wait for 1:10 PM. The owner: "THIS DOESN'T TOUCH
  // THE POKER ENGINE ... PUSH AND PUBLISH AS SOON AS ITS AVAILABLE!"
  'the welcome chips of a new member':
    'CREATE OR REPLACE FUNCTION public.fn_ca_signup_bonus_on_member() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;',
  'the message a cashing player gets':
    'CREATE OR REPLACE FUNCTION public.trg_ca_notify_tournament_cash() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;',
  // PR #14910 (2026-12-28): the word "drop" in a sentence held a 90.00 payment for hours.
  'a payment whose note says the jackpot drop was taken': `
DO $pay$ BEGIN
  UPDATE public.clubs SET chip_treasury = chip_treasury - 90;
  PERFORM public.fn_ca_declare_ledger('settlement', 'club_treasury', NULL, NULL, 'k', ARRAY['clubs']);
  RAISE NOTICE 'paid with the rake and the jackpot drop already taken';
END $pay$;
`,
  'a promo rule and its notice': `
BEGIN;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_only_heater_scan() RETURNS void LANGUAGE plpgsql AS $$
BEGIN UPDATE public.hands SET id = id; END $$;
INSERT INTO public.notifications (user_id) SELECT user_id FROM public.club_members;
COMMIT;
`,
  'a rewrite of a report, proved with a throwaway row': `
DO $edit$ DECLARE d text := pg_get_functiondef('public.fn_vip_funnel_report(date)'::regprocedure);
BEGIN EXECUTE replace(d, 'a', 'b'); INSERT INTO public.tournaments (id) VALUES (gen_random_uuid());
RAISE EXCEPTION 'undone'; EXCEPTION WHEN raise_exception THEN NULL; END $edit$;
`,
};

// December 31, 2026: what a rewritten function says is not what the block does. Two pull
// requests were held for a word in the text they put into an alert and a report.
const REWRITE_CASES: Record<string, string> = {
  // #15295: the lane doctrine is given a rule that reads pg_proc by a pattern.
  'a rule about the catalog, written into a check': `
DO $doctrine$
DECLARE
  v_def text := pg_get_functiondef('public.fn_ca_settlement_lane_doctrine()'::regprocedure);
  v_old constant text := $o$  RETURN jsonb_build_object($o$;
  v_new constant text := $n$  SELECT string_agg(p.proname, ',') INTO v_set FROM pg_catalog.pg_proc p
   WHERE p.prosrc LIKE '%cancellation_' || 'lane(%' AND p.prosrc ~* 'lane\\s*club';
  RETURN jsonb_build_object($n$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM 'a126112e3aaac1d293cef2df587dd86f' THEN RAISE EXCEPTION 'drift'; END IF;
  EXECUTE replace(v_def, v_old, v_new);
END $doctrine$;
`,
  // #15392: engine_ms is a key in the facts of an alert.
  'a key of an alert that begins like the machinery': `
DO $patch$
DECLARE
  v_ingest text := pg_get_functiondef('public.fn_ca_table_stall_watch_ingest(text,timestamptz,bigint)'::regprocedure);
  c_loop_old constant text := $a$    FOR r IN SELECT 1$a$;
BEGIN
  v_ingest := replace(v_ingest, c_loop_old, $n$    FOR r IN SELECT x.engine_ms
      || jsonb_build_object('maintenance_thawed_at', v_last_thaw, 'engine_ms', r.engine_ms);$n$);
  EXECUTE v_ingest;
END $patch$;
`,
  'the same key in the block itself': `
DO $alert$ BEGIN
  EXECUTE 'SELECT 1';
  PERFORM public.fn_record_operational_alert('a', 'b', 'C', 'firing', 'info', jsonb_build_object('engine_ms', 5));
END $alert$;
`,
};

const ENGINE_OR_AMBIGUOUS_CASES: Record<string, string> = {
  // #15460: server/src never names this guard. Every hand save runs it.
  'a guard that runs inside every hand save': `
CREATE OR REPLACE FUNCTION smarter_private.f06_hand_dispatch_guard(tid uuid, hn bigint) RETURNS void LANGUAGE plpgsql AS $$ BEGIN RETURN; END $$;
`,
  'the same guard rewritten from its own text': `
DO $edit$ DECLARE d text := pg_get_functiondef('smarter_private.f06_hand_dispatch_guard(uuid,bigint)'::regprocedure);
BEGIN EXECUTE replace(d, 'a', $n$ a longer; text $n$); END $edit$;
`,
  'a rewrite whose new text ends the function and drops a table of play': `
DO $edit$ DECLARE d text := pg_get_functiondef('public.fn_vip_funnel_report(date)'::regprocedure);
BEGIN EXECUTE replace(d, 'END', $n$END; $function$; DROP TABLE public.hand_history; --$n$); END $edit$;
`,
  'a rewrite of functions named in a list': `
DO $edit$ DECLARE r record; d text;
BEGIN FOR r IN SELECT * FROM (VALUES ('public.atomic_table_buyin(uuid)')) AS t(sig) LOOP
  d := pg_get_functiondef(r.sig::regprocedure); EXECUTE replace(d, 'a', 'b'); END LOOP; END $edit$;
`,
  'a rewrite beside a command made from a search': `
DO $edit$ DECLARE d text := pg_get_functiondef('public.fn_vip_funnel_report(date)'::regprocedure); c text;
BEGIN EXECUTE replace(d, 'a', 'b');
  EXECUTE $q$SELECT string_agg(format('ALTER %s', oid), ';') FROM pg_proc WHERE proname LIKE 'fn_cash%'$q$ INTO c;
  EXECUTE c; END $edit$;
`,
  'a definition with more added to it': `
DO $edit$ DECLARE d text := pg_get_functiondef('public.fn_vip_funnel_report(date)'::regprocedure);
  more text := (SELECT string_agg(x, ';') FROM pg_proc WHERE proname LIKE 'fn_cash%');
BEGIN EXECUTE d || more; END $edit$;
`,
  'the machinery named with its arguments': `
DO $x$ BEGIN EXECUTE pg_get_functiondef('public.fn_platform_brand_new(uuid)'::regprocedure); END $x$;
`,
  'a function the engine calls, in a change about promos': `
CREATE OR REPLACE FUNCTION public.fn_ca_promo_only_heater_scan() RETURNS void LANGUAGE sql AS $$ SELECT 1 $$;
CREATE OR REPLACE FUNCTION public.atomic_table_buyin(p uuid) RETURNS void LANGUAGE sql AS $$ SELECT 1 $$;
`,
  'an engine function rewritten from its own text': `
DO $edit$ BEGIN EXECUTE replace(pg_get_functiondef('public.atomic_table_buyin(uuid)'::regprocedure), 'a', 'b'); END $edit$;
`,
  'an engine function named to a helper': `
CREATE FUNCTION pg_temp.swap(p text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN EXECUTE pg_get_functiondef(p::regprocedure); END $$;
SELECT pg_temp.swap('public.atomic_table_buyin(uuid)');
`,
  'functions found by a pattern': `
DO $all$ DECLARE r record; BEGIN FOR r IN SELECT oid::regprocedure AS f FROM pg_proc WHERE proname LIKE 'fn_cash%' LOOP
EXECUTE format('ALTER FUNCTION %s SET work_mem = %L', r.f, '64MB'); END LOOP; END $all$;
`,
  'rights taken from the engine': `REVOKE EXECUTE ON FUNCTION public.atomic_table_buyin(uuid) FROM service_role;`,
  'a rule on a table of play': `CREATE TRIGGER t AFTER INSERT ON public.hand_history FOR EACH ROW EXECUTE FUNCTION public.fn_x();`,
  'a block that drops an engine table': `
DO $x$ BEGIN DROP TABLE public.hand_history; END $x$;
`,
  'what runs while a hand is saved':
    'CREATE OR REPLACE FUNCTION public.fn_union_pnl_capture_accepted_cash() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;',
  'a link to a table of play': `CREATE TABLE public.notes (id int REFERENCES public.hand_history(id));`,
  'a table renamed to one of the engine': `ALTER TABLE public.notes RENAME TO hand_history;`,
  'a command hidden behind an escaped quote': String.raw`INSERT INTO public.notes VALUES (E'a\''); DROP TABLE public.hand_history; -- ');`,
  'the freeze itself': `CREATE OR REPLACE FUNCTION public.fn_platform_frozen() RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;`,
  'a Horse switch turned on': `UPDATE public.ca_horse_style_switch SET state = 'on';`,
  'a file nobody can read': `CREATE TABLE public.notes (note text DEFAULT 'open);`,
  'digest plus an engine edit': REPORT_PATCH + 'ALTER TABLE public.tournaments ADD COLUMN x int;',
  'digest patched alongside another function': REPORT_PATCH.replace(
    'fn_sp_digest_promo_chips',
    'atomic_table_buyin'
  ),
  'a report beside a money function': `
CREATE OR REPLACE FUNCTION public.fn_vip_funnel_report() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;
CREATE OR REPLACE FUNCTION public.credit_chips() RETURNS void LANGUAGE plpgsql AS $$ BEGIN NULL; END; $$;
`,
  'alters tournaments': 'ALTER TABLE public.tournaments ADD COLUMN IF NOT EXISTS note TEXT;',
  'alters hand_history': 'CREATE INDEX IF NOT EXISTS idx_hh ON public.hand_history (created_at);',
  'alters clubs': 'ALTER TABLE public.clubs ADD COLUMN IF NOT EXISTS badge TEXT;',
  'alters profiles': 'ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS x TEXT;',
  'alters chip_ledger': 'ALTER TABLE public.chip_ledger ADD COLUMN IF NOT EXISTS note TEXT;',
  'touches schema-evidence function': `
CREATE OR REPLACE FUNCTION public.fn_ca_guarantee_funding(p_id uuid) RETURNS void LANGUAGE plpgsql AS $$ BEGIN NULL; END; $$;
`,
  'creates event trigger': `
CREATE EVENT TRIGGER trg_bad ON ddl_command_end EXECUTE FUNCTION public.fn_home_game_recap_prompt();
`,
  'daily-maintenance window file': `
-- @install-window: daily-maintenance
ALTER TABLE public.commander_home_game_reviews ADD COLUMN IF NOT EXISTS x TEXT;
`,
  'mixed non-engine + engine': `
ALTER TABLE public.commander_home_game_reviews ADD COLUMN IF NOT EXISTS x TEXT;
ALTER TABLE public.tournaments ADD COLUMN IF NOT EXISTS y TEXT;
`,
  'pg_temp.replace_once patching engine function': `
BEGIN;
CREATE FUNCTION pg_temp.replace_once(src text, needle text, replacement text, label text) RETURNS text LANGUAGE plpgsql AS $$ BEGIN RETURN src; END; $$;
DO $bad$
DECLARE s text := pg_get_functiondef('public.fn_ca_guarantee_funding(uuid)'::regprocedure);
BEGIN EXECUTE s; END;
$bad$;
COMMIT;
`,
};

describe('non-engine migrations skip engine cutover wait across all 4 layers', () => {
  it('PREMISE: no non-test poker engine file in server/src/** queries or calls any NON_ENGINE_DOMAIN_PATTERNS object', () => {
    const refRe = /\.(?:from|rpc)\(\s*['"`]([a-zA-Z0-9_]+)['"`]/g;
    const hits: string[] = [];
    for (const file of walkTs(join(ROOT, 'server/src'))) {
      const src = readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:])\/\/.*$/gm, '$1');
      let m: RegExpExecArray | null;
      while ((m = refRe.exec(src))) {
        const sym = m[1].toLowerCase();
        if (NON_ENGINE_DOMAIN_PATTERNS.some((p) => p.test(sym))) {
          hits.push(`${file}: ${sym}`);
        }
      }
    }
    expect(hits).toEqual([]);
  });

  it('PREMISE: a report, offer card or watch job is used by nothing outside its own list', () => {
    const list = readFileSync(join(ROOT, 'scripts/ci/non-engine-migration.mjs'), 'utf8')
      .split('// Reports, offer cards and watch jobs')[1]
      .split(']);')[0];
    const names = [...list.matchAll(/^ {2}\/\^(.+)\$\/,$/gm)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(10);
    const inList = new RegExp(`^(?:${names.join('|')})$`);
    const used = new RegExp(`\\b(?:${names.join('|')})\\b`);
    // Deleting an account also deletes that person's browser events; the minute
    // watch multiplexer also drives off-peak bus_event_log catch-up pruning.
    const known = ['fn_delete_user_gdpr', 'sp_ca_minute_watch_dispatcher'];

    const engine = walkTs(join(ROOT, 'server/src')).filter((file) =>
      used.test(readFileSync(file, 'utf8'))
    );
    expect(engine, 'the engine names one of them: take it off the list').toEqual([]);

    const dir = join(ROOT, 'supabase/migrations');
    const functions =
      /\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.|smarter_private\.)?"?(\w+)"?\s*\([\s\S]*?(\$\w*\$)([\s\S]*?)\2/gi;
    const latest = new Map<string, string>();
    const triggers: string[] = [];
    for (const file of readdirSync(dir).sort()) {
      if (!file.endsWith('.sql')) continue;
      const sql = readFileSync(join(dir, file), 'utf8').replace(/--[^\n]*/g, '');
      if (!used.test(sql)) continue;
      for (const m of sql.matchAll(functions)) latest.set(m[1].toLowerCase(), m[3]);
      for (const m of sql.matchAll(/\bCREATE\s+(?:CONSTRAINT\s+)?TRIGGER\b[^;]*;/gi))
        if (used.test(m[0])) triggers.push(`${file}: ${m[0]}`);
    }
    const callers = [...latest]
      .filter(([name, body]) => !inList.test(name) && !known.includes(name) && used.test(body))
      .map(([name]) => name);
    expect(callers, 'something outside the list now depends on it: take it off').toEqual([]);
    expect(triggers).toEqual([]);
  });

  it('JS and Python classifiers agree on every non-engine and engine/ambiguous case', () => {
    const nonEngineLabels = Object.keys(NON_ENGINE_CASES);
    const nonEngineSqls = Object.values(NON_ENGINE_CASES);
    const pyNonEngine = classifyPython(nonEngineSqls);
    nonEngineLabels.forEach((label, i) => {
      expect(
        isNonEngineMigration(nonEngineSqls[i]),
        `JS should classify non-engine: ${label}`
      ).toBe(true);
      expect(pyNonEngine[i], `Python should classify non-engine: ${label}`).toBe(true);
    });

    const outsideCases = { ...OUTSIDE_CASES, ...REWRITE_CASES };
    const outside = Object.values(outsideCases);
    const pyOutside = classifyPython(outside);
    Object.keys(outsideCases).forEach((label, i) => {
      expect(isNonEngineMigration(outside[i]), `JS holds what is not the engine's: ${label}`).toBe(
        true
      );
      expect(pyOutside[i], `Python holds what is not the engine's: ${label}`).toBe(true);
    });

    const engineLabels = Object.keys(ENGINE_OR_AMBIGUOUS_CASES);
    const engineSqls = Object.values(ENGINE_OR_AMBIGUOUS_CASES);
    const pyEngine = classifyPython(engineSqls);
    expect(engineLabels.filter((_, i) => isNonEngineMigration(engineSqls[i]))).toEqual([]);
    engineLabels.forEach((label, i) => {
      expect(isNonEngineMigration(engineSqls[i]), `JS should fail closed: ${label}`).toBe(false);
      expect(pyEngine[i], `Python should fail closed: ${label}`).toBe(false);
    });
  });

  it('every name the engine uses is recorded, so a change to it waits', () => {
    const recorded = recordedSurface()!;
    const missing = readSurface(ROOT).filter((name: string) => !recorded.has(name));
    expect(missing, 'run: node scripts/ci/engine-database-surface.mjs --write').toEqual([]);
    for (const name of [
      'atomic_table_buyin',
      'hand_history',
      'table_seats',
      'tournaments',
      'fn_ca_guarantee_funding',
      'weekly_payout_next_round',
    ])
      expect(recorded.has(name), name).toBe(true);
  });

  it('what a hand save calls is recorded, and a later migration cannot add to it unseen', () => {
    const list = handSaveFunctions(ROOT);
    const recorded = recordedSurface()!;
    expect(list.names).toContain('f06_hand_dispatch_guard');
    expect(list.names.filter((name: string) => !recorded.has(name))).toEqual([]);
    // Promotions, messages and reports never wait (owner, December 22 and 28).
    expect(list.names.filter((name: string) => NEVER_WAITS.test(name))).toEqual([]);
    // The query that reads the list stops at the same names.
    expect(readFileSync(join(ROOT, 'scripts/ci/sql/hand-save-functions.sql'), 'utf8')).toContain(
      NEVER_WAITS.source.replaceAll('(?:', '(')
    );

    const dir = join(ROOT, 'supabase/migrations');
    const files = readdirSync(dir)
      .filter((name) => /^\d{14}_.*\.sql$/.test(name))
      .sort()
      .map((name) => [name, readFileSync(join(dir, name), 'utf8')] as [string, string]);
    expect(
      newInAHandSave(list, files),
      'a hand save calls a function that is not recorded: add it to scripts/ci/hand-save-functions.json, then run node scripts/ci/engine-database-surface.mjs --write'
    ).toEqual([]);

    const make = (name: string, body: string) =>
      `CREATE OR REPLACE FUNCTION public.${name}() RETURNS void LANGUAGE plpgsql AS $f$ BEGIN ${body} END $f$;`;
    const later = (body: string): [string, string][] => [
      ['20270101000000_a.sql', make('fn_new_check', 'NULL;') + make('fn_ca_promo_new', 'NULL;')],
      ['20270101000001_b.sql', body],
    ];
    const save = 'fn_ca_commit_hand_settlement';
    const found = ['20270101000001_b.sql: fn_ca_commit_hand_settlement calls fn_new_check'];
    expect(newInAHandSave(list, later(make(save, 'PERFORM fn_new_check();')))).toEqual(found);
    expect(
      newInAHandSave(
        list,
        later(`DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('public.${save}()'::regprocedure),
          'a', 'PERFORM fn_new_check();'); END $x$;`)
      )
    ).toEqual(found);
    for (const quiet of [
      make(save, 'PERFORM fn_ca_promo_new();'),
      make(save, '-- fn_new_check()\n NULL;'),
      make('fn_vip_funnel_report', 'PERFORM fn_new_check();'),
    ])
      expect(newInAHandSave(list, later(quiet)), quiet).toEqual([]);
  });

  it('both languages give one answer on the migrations of the last weeks, and most do not wait', () => {
    const dir = join(ROOT, 'supabase/migrations');
    const files = readdirSync(dir)
      .filter((name) => name.endsWith('.sql'))
      .sort()
      .slice(-600);
    const texts = files.map((name) => readFileSync(join(dir, name), 'utf8'));
    const python = classifyPython(texts);
    expect(files.filter((_, i) => isNonEngineMigration(texts[i]) !== python[i])).toEqual([]);
    // The owner's order in one number.
    expect(python.filter(Boolean).length / files.length).toBeGreaterThan(0.5);
  });

  it('a list that cannot be read lets nothing new through', () => {
    expect(engineObjectsChanged('SELECT 1;', null)).toEqual(['?']);
  });

  it('admits every verified independent change at every minute, even during breaks and freezes', () => {
    const files = Object.values(NON_ENGINE_CASES).map((sql, i) => ({
      path: `supabase/migrations/20261223000714_feature_${i}.sql`,
      changeType: 'ADDED',
      sql,
    }));
    for (let minute = 0; minute < 1440; minute++) {
      const nowMs = at('2026-12-23T00:00:00Z') + minute * 60000;
      expect(
        mergeWindowVerdict({
          nowMs,
          cadence: 'three-hourly',
          baseRef: 'main',
          files,
          labels: [],
          body: '',
        }).state
      ).toBe('success');
    }
  });

  it('Layer 1 (Merge Gate): non-engine migration PRs pass Migration merge window 24/7 while engine migrations still wait', () => {
    // 18:30 CST (inside the 19:00 3-hourly cutover hold) and 01:30 CST (inside nightly 23:45-04:15 freeze)
    const times = [at('2026-12-23T00:30:00Z'), at('2026-12-23T07:30:00Z')];
    for (const nowMs of times) {
      const nonEngineFiles = [
        {
          path: 'supabase/migrations/20261223000714_home_game_review_category_stars.sql',
          changeType: 'ADDED',
          sql: NON_ENGINE_CASES['Home Games review stars + recap function + probe'],
        },
      ];
      expect(ordinaryMigrations(nonEngineFiles)).toEqual([]);
      const ok = mergeWindowVerdict({
        nowMs,
        cadence: 'three-hourly',
        baseRef: 'main',
        files: nonEngineFiles,
        labels: [],
        body: '',
      });
      expect(ok.state).toBe('success');
      expect(ok.description).toContain('Non-engine');

      const engineFiles = [
        {
          path: 'supabase/migrations/20261223000715_engine_tournament_change.sql',
          changeType: 'ADDED',
          sql: ENGINE_OR_AMBIGUOUS_CASES['alters tournaments'],
        },
      ];
      expect(ordinaryMigrations(engineFiles)).toEqual([engineFiles[0].path]);
      const held = mergeWindowVerdict({
        nowMs,
        cadence: 'three-hourly',
        baseRef: 'main',
        files: engineFiles,
        labels: [],
        body: '',
      });
      expect(held.state).toBe('failure');
    }
  });

  it('Layer 2 (Dispatcher): non-engine migrations dispatch immediately during 3-hourly holds and nightly freezes (still avoiding :50-:03)', () => {
    const migPath = 'supabase/migrations/20261223000714_home_game_review_category_stars.sql';
    const sql = NON_ENGINE_CASES['Home Games review stars + recap function + probe'];
    // Inside 3-hourly hold (18:30 CST = 00:30 UTC, outside :50-:03)
    const daytimeHold = planDispatch(
      [migPath],
      () => sql,
      at('2026-12-23T00:30:00Z'),
      [],
      'three-hourly'
    );
    expect(daytimeHold.nonEngineOnly).toBe(true);
    expect(daytimeHold.waitSeconds).toBe(0);
    expect(daytimeHold.heldForThreeHourlyCutover).toBe(false);
    expect(daytimeHold.heldForDailyRelease).toBe(false);

    // Inside nightly freeze (01:30 CST = 07:30 UTC, outside :50-:03)
    const nightlyFreeze = planDispatch(
      [migPath],
      () => sql,
      at('2026-12-23T07:30:00Z'),
      [],
      'three-hourly'
    );
    expect(nightlyFreeze.nonEngineOnly).toBe(true);
    expect(nightlyFreeze.waitSeconds).toBe(0);
    expect(nightlyFreeze.heldForDailyRelease).toBe(false);
    expect(nightlyFreeze.heldForThreeHourlyCutover).toBe(false);

    // Still avoids the short :50-:03 active live table break (00:55 UTC -> waits 9 min to 01:04 UTC)
    expect(
      admissibleAt(at('2026-12-23T00:55:00Z'), 1, false, 'three-hourly', { nonEngineOnly: true })
    ).toBe(false);
    expect(
      admissibleAt(at('2026-12-23T01:04:00Z'), 1, false, 'three-hourly', { nonEngineOnly: true })
    ).toBe(true);
  });

  it('Layer 3 (Applier): releaseFreezeAdmission admits nonEngine=true inside holds/freezes and apply-recorded-migration wires it', () => {
    expect(
      releaseFreezeAdmission({
        nowMs: at('2026-12-23T00:30:00Z'),
        cadence: 'three-hourly',
        nonEngine: true,
      })
    ).toEqual({ admit: true, basis: 'non_engine_migration' });
    expect(
      releaseFreezeAdmission({
        nowMs: at('2026-12-23T07:30:00Z'),
        cadence: 'three-hourly',
        nonEngine: true,
      })
    ).toEqual({ admit: true, basis: 'non_engine_migration' });
    expect(
      releaseFreezeAdmission({
        nowMs: at('2026-12-23T00:30:00Z'),
        cadence: 'three-hourly',
        nonEngine: false,
      }).admit
    ).toBe(false);

    const applierSrc = readFileSync(join(ROOT, 'scripts/ci/apply-recorded-migration.mjs'), 'utf8');
    expect(applierSrc).toContain('isNonEngineMigration(sql)');
    expect(applierSrc).toContain('nonEngine: IS_NON_ENGINE_MIGRATION');
  });

  it('Layer 4b (Backup Export Decoupling): non-engine migrations never wait on active Backup exports while engine migrations still hold', () => {
    const activeExportJob = [
      {
        name: 'refresh',
        status: 'in_progress',
        steps: [
          {
            name: 'Decide whether the production copy is due',
            status: 'completed',
            conclusion: 'success',
          },
          { name: 'Export the production structure (read-only)', status: 'in_progress' },
        ],
      },
    ];
    const nonEngineRes = shouldHoldMigrationForBackupExport(
      activeExportJob,
      NON_ENGINE_CASES['Home Games review stars + recap function + probe']
    );
    expect(nonEngineRes.hold).toBe(false);
    expect(nonEngineRes.engineInert).toBe(true);

    const engineRes = shouldHoldMigrationForBackupExport(
      activeExportJob,
      ENGINE_OR_AMBIGUOUS_CASES['alters tournaments']
    );
    expect(engineRes.hold).toBe(true);
    expect(engineRes.engineInert).toBe(false);
  });

  it('Layer 4c (Install Lane Isolation): non-engine target skips older held engine migrations while preserving non-engine version order', () => {
    const olderEngine = '20261223000100_engine_tournaments_change.sql';
    const olderNonEngine = '20261223000200_home_game_older.sql';
    const targetNonEngine = '20261223000300_home_game_newer.sql';
    const sqlByFile: Record<string, string> = {
      [olderEngine]: ENGINE_OR_AMBIGUOUS_CASES['alters tournaments'],
      [olderNonEngine]: NON_ENGINE_CASES['Home Games review stars + recap function + probe'],
      [targetNonEngine]: NON_ENGINE_CASES['Referrals signup settlement function + revoke + probe'],
    };
    const plan = pendingOlderFiles({
      target: targetNonEngine,
      files: [olderEngine, olderNonEngine, targetNonEngine],
      readSql: (f: string) => sqlByFile[f],
      installed: [],
    });
    expect(plan.install).toEqual([olderNonEngine]);
    expect(plan.skippedEngineHeld).toEqual([olderEngine]);
  });

  it('Layer 4d (Watch): merge-window-watch never false-pages when only non-engine PRs are open', () => {
    const win = { open: at('2026-12-23T01:10:00Z'), close: at('2026-12-23T01:27:00Z') };
    expect(windowVerdict(win, [])).toBe('not-needed');
  });
});
