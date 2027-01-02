import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { carryTriggers } from '../helpers/carryForward';
import { carriedPast } from '../helpers/laterBodies';
import { definitionIn, functionNow } from '../helpers/newestFunctionText';
import { postgresBin } from '../helpers/postgresBin';
import { PromoStory } from '../helpers/promoStory';

/**
 * THE RUNNING DIAMOND SUPPLY IS COMPARED WITH THE REGISTER EVERY HOUR (2027-01-01).
 *
 * The register's trigger keeps a running total that new register rows are stamped from, and nothing
 * checked it. Production's own hourly watch is played here on PostgreSQL with the real trigger: a
 * direct write that parts the two is one warning, a replica session is refused, and the rows of ended
 * connections are folded away while writers are running.
 */
const DIR = resolve(__dirname, '../../supabase/migrations');
const files = readdirSync(DIR).sort();
const read = (part: string) => {
  const found = files.filter((f) => f.includes(part));
  if (found.length !== 1) throw new Error(`${part}: ${found.length} files`);
  return { file: found[0], sql: readFileSync(resolve(DIR, found[0]), 'utf8') };
};
const CAPTURE = read('20261213125848_').sql;
const { file: FILE, sql: MIGRATION } = read(
  '_the_running_diamond_supply_is_compared_every_hour.sql'
);
const WATCH = 'fn_ca_diamond_trial_balance_watch';
const PSQL = `${postgresBin()}/psql -X -qAt -v ON_ERROR_STOP=1 -U postgres -d postgres`;

/** Production's own watch: its last whole definition, the one substitution since, and its limits. */
const watchAsInstalled = () => {
  const born = definitionIn(read('20260919223032_').sql, WATCH)!;
  const edit = read('20261004224309_').sql;
  const from = edit.indexOf('CREATE OR REPLACE FUNCTION pg_temp.ca_audit_subst(');
  return `${born};
    ${edit.slice(from, edit.indexOf('-- 2. THE HEALTH REPORT', from))}
    ALTER FUNCTION public.${WATCH}() SET lock_timeout = '2s';
    ALTER FUNCTION public.${WATCH}() SET statement_timeout = '30s';`;
};

const move = (amount: number, asset = 'diamonds') =>
  `INSERT INTO public.ca_mint_ledger (action, asset, amount) VALUES ('${amount > 0 ? 'mint' : 'burn'}', '${asset}', ${Math.abs(amount)});`;
/** A row left by a connection that ended. These numbers are above any the system hands out. */
const ended = (rows: number) =>
  `INSERT INTO smarter_private.diamond_supply_parts SELECT 90000000 + g, g FROM generate_series(1, ${rows}) g;
   UPDATE smarter_private.diamond_supply_parts SET net = net - (SELECT sum(g) FROM generate_series(1, ${rows}) g) WHERE writer_pid = 0;`;

describe('the running Diamond supply is compared every hour', () => {
  let db: PromoStory;
  const watch = () => db.play(`SET client_min_messages = error; SELECT public.${WATCH}();`);
  const alerts = () =>
    db.play(
      `SELECT string_agg(alertname || ' ' || severity || ' ' || status, ', ' ORDER BY id) FROM public.operational_alert_events`
    );
  const totals = () =>
    db
      .play(
        `SELECT sum(net) FROM smarter_private.diamond_supply_parts; SELECT public.fn_ca_mint_supply('diamonds');`
      )
      .split('\n')
      .map(Number);
  const rows = () => Number(db.play('SELECT count(*) FROM smarter_private.diamond_supply_parts'));

  beforeAll(() => {
    db = PromoStory.empty();
    db.play(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA smarter_private;
      CREATE TABLE public.ca_mint_ledger (id bigserial PRIMARY KEY, action text, asset text, amount numeric);
      CREATE FUNCTION public.fn_ca_mint_supply(p_asset text) RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER AS $$
        SELECT COALESCE(SUM(CASE WHEN action = 'mint' THEN amount ELSE -amount END), 0) FROM public.ca_mint_ledger WHERE asset = p_asset $$;
      CREATE TABLE public.ca_diamond_incidents (id bigserial PRIMARY KEY, occurred_at timestamptz DEFAULT now(), rule text, severity text,
        user_id uuid, amount numeric, writer text, detail jsonb, resolved_at timestamptz, resolution text);
      CREATE FUNCTION public.fn_ca_diamond_incident(text, text, uuid, numeric, text, jsonb) RETURNS void LANGUAGE sql AS $$
        INSERT INTO public.ca_diamond_incidents (rule, severity, user_id, amount, writer, detail) VALUES ($1, $2, $3, $4, $5, $6) $$;
      CREATE FUNCTION public.fn_ca_diamond_trial_balance(timestamptz) RETURNS TABLE(account text, balance_now numeric, balance_delta numeric,
        journal_net numeric, mint_net numeric, difference numeric, note text) LANGUAGE sql STABLE AS $$
        SELECT 'register', 1::numeric, 0::numeric, 0::numeric, 0::numeric, 0::numeric, 'fine' $$;
      CREATE TABLE public.operational_alert_events (id bigserial PRIMARY KEY, source text, alertname text, status text, severity text, payload jsonb);
      -- The alert store, cut to its rule: one open row for each problem a producer names.
      CREATE FUNCTION public.fn_record_operational_alert(p_source text, p_key text, p_name text, p_status text, p_severity text, p_payload jsonb)
      RETURNS bigint LANGUAGE plpgsql AS $$
      DECLARE v_id bigint;
      BEGIN
        IF p_payload->>'problem_key' = current_setting('test.refuse', true) THEN RAISE EXCEPTION 'the alert store is refused'; END IF;
        UPDATE public.operational_alert_events SET status = p_status WHERE source = p_source AND status = 'firing'
           AND payload->>'problem_key' = p_payload->>'problem_key' RETURNING id INTO v_id;
        IF v_id IS NULL THEN
          INSERT INTO public.operational_alert_events (source, alertname, status, severity, payload)
          VALUES (p_source, p_name, p_status, p_severity, p_payload) RETURNING id INTO v_id;
        END IF;
        RETURN v_id;
      END $$;
      CREATE TABLE smarter_private.reliability_alert_classes (priority int, source_pattern text, alertname_pattern text, severity_pattern text,
        incident_class text, default_severity text, escalate_immediately boolean, is_incident boolean, note text);
      CREATE FUNCTION public.fn_ca_is_protected_cluster() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;
      SET check_function_bodies = off;
      ${functionNow('fn_ca_refuse_replica_money_write', FILE).text};
      ${watchAsInstalled()}
      REVOKE ALL ON FUNCTION public.${WATCH}() FROM PUBLIC;
      GRANT EXECUTE ON FUNCTION public.${WATCH}() TO service_role;`);
    db.play(move(1000) + move(777, 'chips'));
    db.play(CAPTURE);
    db.play('INSERT INTO smarter_private.diamond_supply_parts VALUES (0, 1000);');
  }, 60_000);
  afterAll(() => db?.stop());

  it('BEFORE: a write past the trigger parts the two, and the hour says nothing', () => {
    db.play(`SET session_replication_role = replica; ${move(50)}`);
    expect(totals()).toEqual([1000, 1050]);
    watch();
    expect(alerts()).toBe('');
    db.play('UPDATE smarter_private.diamond_supply_parts SET net = net + 50 WHERE writer_pid = 0;');
  });

  it('installs where the opening row, or every row, is missing, as on a copy of the schema alone', () => {
    const inside = MIGRATION.replace(/^BEGIN;$/m, '').replace(/^COMMIT;$/m, 'ROLLBACK;');
    for (const gone of ['WHERE writer_pid = 0', '']) {
      const rest = `${ended(3)} DELETE FROM smarter_private.diamond_supply_parts ${gone};`;
      expect(db.refusal(`BEGIN; ${rest} ${inside}`), gone).toBeNull();
    }
  });

  describe('after the migration', () => {
    beforeAll(() => {
      db.play(MIGRATION);
      // And whatever later migrations make of it.
      for (const [schema, name] of [
        ['public', WATCH],
        ['public', 'fn_ca_refuse_replica_money_write'],
        ['smarter_private', 'fn_ca_diamond_running_supply_check'],
        ['smarter_private', 'fn_ca_diamond_supply_fold'],
      ]) {
        const now = db.play(
          `SELECT pg_get_functiondef(oid) FROM pg_proc WHERE proname = '${name}' AND pronamespace = '${schema}'::regnamespace`
        );
        const later = carriedPast(FILE.slice(0, 14), name, now);
        if (later !== now) db.play(`${later};`);
      }
      // Dropping or switching off the guard changes no function, so its triggers go on too.
      carryTriggers(db, '_the_running_diamond_supply_is_compared_every_hour.sql');
    });
    beforeEach(() => {
      db.play('TRUNCATE public.operational_alert_events, public.ca_diamond_incidents;');
      expect(totals()[0]).toBe(totals()[1]);
    });

    it('an hour that agrees says nothing, and the trial balance still files its summary', () => {
      db.play(move(25) + move(-5) + move(3, 'chips'));
      expect(watch()).toBe('0');
      expect(alerts()).toBe('');
      expect(db.play("SELECT string_agg(rule, ',') FROM public.ca_diamond_incidents")).toBe(
        'DR11:trial_balance_summary'
      );
    });

    it('a write with the trigger switched off is one warning, kept until they agree again', () => {
      db.play(ended(3));
      db.play(`ALTER TABLE public.ca_mint_ledger DISABLE TRIGGER ca_diamond_supply_delta; ${move(-40)}
               ALTER TABLE public.ca_mint_ledger ENABLE TRIGGER ca_diamond_supply_delta;`);
      const before = rows();
      watch();
      watch();
      expect(alerts()).toBe('DiamondRunningSupplyBreak warning firing');
      expect(db.play(`SELECT payload->>'difference' FROM public.operational_alert_events`)).toBe(
        '40'
      );
      // The rows are the evidence: nothing is folded while they disagree.
      expect(rows()).toBe(before);
      db.play(
        'UPDATE smarter_private.diamond_supply_parts SET net = net - 40 WHERE writer_pid = 0;'
      );
      watch();
      expect(alerts()).toBe('DiamondRunningSupplyBreak warning resolved');
      expect(rows()).toBeLessThan(before);
    });

    it('a lost opening row is the same warning, not a quiet full read on every write', () => {
      const net = db.play(
        'DELETE FROM smarter_private.diamond_supply_parts WHERE writer_pid = 0 RETURNING net'
      );
      watch();
      expect(alerts()).toBe('DiamondRunningSupplyBreak warning firing');
      db.play(`INSERT INTO smarter_private.diamond_supply_parts VALUES (0, ${net});`);
      watch();
      expect(alerts()).toBe('DiamondRunningSupplyBreak warning resolved');
    });

    it('a comparison that fails is said, and never costs the trial balance its findings', () => {
      const broken = `ALTER TABLE smarter_private.diamond_supply_parts RENAME TO gone;
        SET client_min_messages = error;`;
      db.play(`${broken} SELECT public.${WATCH}();`);
      expect(alerts()).toBe('DiamondRunningSupplyNotCompared warning firing');
      // Even when the alert store refuses too.
      db.play(
        `SET client_min_messages = error; SET test.refuse = 'not-compared'; SELECT public.${WATCH}();`
      );
      expect(db.play('SELECT count(*) FROM public.ca_diamond_incidents')).toBe('2');
      db.play('ALTER TABLE smarter_private.gone RENAME TO diamond_supply_parts;');
      watch();
      expect(alerts()).toBe('DiamondRunningSupplyNotCompared warning resolved');
    });

    it('the register refuses a replica session, and an ordinary one is not touched', () => {
      const before = totals();
      for (const write of [
        move(9),
        'UPDATE public.ca_mint_ledger SET amount = amount + 1;',
        'DELETE FROM public.ca_mint_ledger;',
        'TRUNCATE public.ca_mint_ledger;',
      ]) {
        expect(db.refusal(`SET session_replication_role = replica; ${write}`), write).toContain(
          'REFUSED'
        );
      }
      expect(totals()).toEqual(before);
      db.play(move(9));
      expect(totals()).toEqual(before.map((n) => n + 9));
    });

    it('folds the rows of ended connections and keeps those of open ones', () => {
      db.play(ended(2500));
      const [total] = totals();
      const open = db.play(`BEGIN; ${move(11)}
        SELECT smarter_private.fn_ca_diamond_supply_fold(1000);
        SELECT smarter_private.fn_ca_diamond_supply_fold(10000) >= 1500;
        SELECT string_agg(CASE writer_pid WHEN 0 THEN 'opening' WHEN pg_backend_pid() THEN 'mine' ELSE 'other' END, ',' ORDER BY writer_pid)
          FROM smarter_private.diamond_supply_parts; COMMIT;`);
      expect(open.split('\n')).toEqual(['1000', 't', 'opening,mine']);
      expect(totals()).toEqual([total + 11, total + 11]);
    });

    it('waits for no writer: a row somebody holds is left for the next hour', () => {
      db.play('SELECT smarter_private.fn_ca_diamond_supply_fold();');
      db.play(ended(5));
      const held =
        'UPDATE smarter_private.diamond_supply_parts SET net = net WHERE writer_pid = 90000003;';
      expect(
        db.during(
          held,
          'SET lock_timeout = 100; SELECT smarter_private.fn_ca_diamond_supply_fold()'
        )
      ).toBe('4');
      expect(totals()[0]).toBe(totals()[1]);
    });

    it('loses nothing while eight writers run and the fold and the comparison run beside them', () => {
      const [start] = totals();
      const writer = `${move(7)} ${move(-3)}`;
      const reading = `SELECT public.${WATCH}();`;
      const out = db.play(`
        \\setenv PGHOST :HOST
        \\setenv PGPORT :PORT
        \\! for w in 1 2 3 4 5 6 7 8; do (for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do echo "${writer}" | ${PSQL} || echo LOST; done) & done; for i in 1 2 3 4 5 6 7 8 9 10 11 12; do echo "SET client_min_messages = error; ${reading}" | ${PSQL} >/dev/null || echo FAILED; done; wait
      `);
      expect(out).toBe('');
      // 120 connections, each up 4. Every reading beside them agreed, so no warning was ever filed.
      expect(alerts()).toBe('');
      expect(totals()).toEqual([start + 480, start + 480]);
      watch();
      expect(rows()).toBeLessThan(12);
      expect(totals()[0]).toBe(totals()[1]);
    }, 120_000);

    it('no client can call either function', () => {
      for (const role of ['anon', 'authenticated', 'service_role'])
        for (const f of [
          'fn_ca_diamond_running_supply_check()',
          'fn_ca_diamond_supply_fold(integer)',
        ])
          expect(
            db.play(`SELECT has_function_privilege('${role}', 'smarter_private.${f}', 'EXECUTE')`)
          ).toBe('f');
    });
  });
});
