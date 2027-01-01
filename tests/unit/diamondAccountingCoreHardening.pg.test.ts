import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { carriedPast } from '../helpers/laterBodies';
import { definitionIn, functionNow } from '../helpers/newestFunctionText';
import { PromoStory } from '../helpers/promoStory';

const ALL_MIGRATIONS = readdirSync(resolve(__dirname, '../../supabase/migrations')).sort();
const readMig = (part: string) => {
  const found = ALL_MIGRATIONS.filter((f) => f.includes(part));
  if (found.length !== 1) throw new Error(`${part}: ${found.length} files`);
  return readFileSync(resolve(__dirname, '../../supabase/migrations', found[0]), 'utf8');
};

const watchBeforeMigration = () => {
  const born = definitionIn(readMig('20260919223032_'), 'fn_ca_diamond_trial_balance_watch')!;
  const edit = readMig('20261004224309_');
  const from = edit.indexOf('CREATE OR REPLACE FUNCTION pg_temp.ca_audit_subst(');
  const running = readMig('20270101081506_');
  const rStart = running.indexOf('DO $edit$');
  const rEnd = running.indexOf('$edit$;', rStart) + '$edit$;'.length;
  return `${born};
    ${edit.slice(from, edit.indexOf('-- 2. THE HEALTH REPORT', from))}
    ALTER FUNCTION public.fn_ca_diamond_trial_balance_watch() SET lock_timeout = '2s';
    ALTER FUNCTION public.fn_ca_diamond_trial_balance_watch() SET statement_timeout = '30s';
    ${running.slice(rStart, rEnd)}`;
};

/**
 * DIAMOND ACCOUNTING CORE HARDENING (2027-01-01).
 *
 * End-to-end PostgreSQL verification chaining:
 *   fn_ca_diamond_snapshot() -> fn_ca_diamond_trial_balance() -> fn_ca_diamond_health()
 * plus fn_ca_diamond_trial_balance_watch() and fn_ca_diamond_economy_watch()
 * through production's own reconstructed function bodies before and after
 * 20270101163800_diamond_accounting_core_shared_split_and_alert_hardening.sql.
 */
const DIR = resolve(__dirname, '../../supabase/migrations');
const FILE = readdirSync(DIR).find((f) =>
  f.endsWith('_diamond_accounting_core_shared_split_and_alert_hardening.sql')
)!;
const MIGRATION = readFileSync(resolve(DIR, FILE), 'utf8');
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const [PLAYER, CERT] = [id(1), id(2)];

describe('diamond accounting core: shared split, single-pass trial balance, named health alerts, DR13 supersession', () => {
  let db: PromoStory;

  const takeSnapshot = () =>
    Number(db.play(`SELECT COALESCE(public.fn_ca_diamond_snapshot(), 0);`));
  const trialBalanceHealth = () =>
    JSON.parse(
      db.play(
        `SELECT json_build_object('status', status, 'detail', detail)::text
           FROM public.fn_ca_diamond_health()
          WHERE area = 'trial balance';`
      )
    ) as { status: string; detail: string };

  beforeAll(() => {
    db = PromoStory.empty();
    db.play(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role;
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT 'service_role'::text $$;
      CREATE SCHEMA IF NOT EXISTS cron;
      CREATE TABLE cron.job (jobid bigserial PRIMARY KEY, jobname text, active boolean);
      CREATE TABLE cron.job_run_details (jobid bigint, status text, end_time timestamptz);
      CREATE SCHEMA IF NOT EXISTS smarter_private;
      CREATE FUNCTION smarter_private.fn_ca_diamond_running_supply_check() RETURNS void LANGUAGE sql AS $$ SELECT NULL $$;

      CREATE TABLE public.profiles (id uuid PRIMARY KEY, diamonds numeric, is_horse boolean DEFAULT false);
      CREATE TABLE public.user_diamonds (user_id uuid PRIMARY KEY, balance numeric);
      CREATE TABLE public.user_diamond_balance (user_id uuid PRIMARY KEY, balance int);
      CREATE TABLE public.diamond_wallets (user_id uuid PRIMARY KEY, balance int);
      CREATE TABLE public.ca_mint_ledger (action text, asset text, holder_type text, holder_id uuid, amount numeric, created_at timestamptz DEFAULT now());
      CREATE TABLE public.ca_diamond_house (id int PRIMARY KEY, balance numeric);
      CREATE TABLE public.ca_diamond_house_ledger (delta numeric, at timestamptz DEFAULT now());
      CREATE TABLE public.poker_diamond_custody (user_id uuid, balance numeric);
      CREATE TABLE public.diamond_spin_days (owner_id uuid, status text, pending_diamonds numeric);
      CREATE TABLE public.test_ticket_float (holder_id uuid, value numeric);
      CREATE TABLE public.diamond_transactions (user_id uuid, amount numeric, counterparty text DEFAULT 'system', issuance_class text DEFAULT 'reward', created_at timestamptz DEFAULT now());
      CREATE TABLE public.ca_diamond_journal_archive (amount numeric, created_at timestamptz DEFAULT now());
      CREATE TABLE public.diamond_debts (amount numeric, settled_at timestamptz);
      CREATE TABLE public.diamond_reward_budgets (period text, engine text, budget_diamonds numeric);
      CREATE TABLE public.ca_cert_accounts (user_id uuid, tagged_at timestamptz DEFAULT now());
      CREATE TABLE public.ca_diamond_snapshots (
        id bigserial PRIMARY KEY,
        taken_at timestamptz DEFAULT now(),
        arena_diamonds numeric,
        profile_diamonds numeric,
        wallet_diamonds numeric,
        cert_diamonds numeric,
        total numeric,
        journaled_delta numeric,
        delta_vs_prev numeric,
        unexplained numeric,
        register_supply numeric,
        house_balance numeric,
        fixture_diamonds numeric,
        register_fixture numeric,
        arena_fixture_diamonds numeric,
        house_register numeric,
        house_ledger_total numeric
      );
      CREATE TABLE public.ca_diamond_incidents (
        id bigserial PRIMARY KEY,
        occurred_at timestamptz DEFAULT now(),
        rule text,
        severity text,
        user_id uuid,
        amount numeric,
        writer text,
        detail jsonb,
        resolved_at timestamptz,
        resolution text
      );

      CREATE FUNCTION public.fn_ca_is_fixture_account(uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT $1 = '${CERT}' $$;
      CREATE FUNCTION public.fn_ca_is_cert_account(uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT $1 = '${CERT}' $$;
      CREATE FUNCTION public.fn_ca_diamond_engine_spent(text, text) RETURNS numeric LANGUAGE sql STABLE AS $$ SELECT 0::numeric $$;
      CREATE FUNCTION public.fn_ca_diamond_rule_mode(text) RETURNS text LANGUAGE sql STABLE AS $$ SELECT 'log'::text $$;
      CREATE FUNCTION public.fn_ca_diamond_player_spend(timestamptz) RETURNS numeric LANGUAGE sql STABLE AS $$ SELECT 10::numeric $$;
      CREATE FUNCTION public.fn_ca_diamond_value_ticket_float(p_user_id uuid DEFAULT NULL) RETURNS numeric LANGUAGE sql STABLE AS $$
        SELECT COALESCE(sum(value), 0)::numeric FROM public.test_ticket_float WHERE p_user_id IS NULL OR holder_id = p_user_id $$;
      CREATE FUNCTION public.fn_ca_mint_supply(text) RETURNS numeric LANGUAGE sql STABLE AS $$
        SELECT COALESCE(sum(CASE WHEN action = 'mint' THEN amount ELSE -amount END), 0) FROM public.ca_mint_ledger WHERE asset = $1 $$;
      CREATE FUNCTION public.fn_ca_arena_diamonds() RETURNS numeric LANGUAGE sql STABLE AS $$
        SELECT COALESCE((SELECT sum(balance) FROM public.poker_diamond_custody), 0)::numeric
             + COALESCE((SELECT sum(pending_diamonds) FROM public.diamond_spin_days WHERE status = 'open'), 0)::numeric
             + public.fn_ca_diamond_value_ticket_float(NULL) $$;
      CREATE FUNCTION public.fn_ca_diamond_incident(
        p_rule text, p_sev text, p_uid uuid, p_amt numeric, p_writer text, p_detail jsonb
      ) RETURNS void LANGUAGE sql AS $$
        INSERT INTO public.ca_diamond_incidents (rule, severity, user_id, amount, writer, detail)
        VALUES (p_rule, p_sev, p_uid, p_amt, p_writer, p_detail) $$;
      CREATE FUNCTION public.fn_ca_raise_drift_incident(
        text, text, text, text, numeric, numeric, numeric, text, text,
        uuid, uuid, uuid, uuid, uuid, uuid, uuid, uuid, uuid, text, boolean, jsonb
      ) RETURNS void LANGUAGE sql AS $$ SELECT NULL $$;

      ${functionNow('fn_ca_diamond_snapshot', FILE).text};
      ${functionNow('fn_ca_diamond_trial_balance', FILE).text};
      ${readFileSync(resolve(__dirname, '../fixtures/diamond-health-preimage-20270101.sql'), 'utf8')}
      ${watchBeforeMigration()}
      ${functionNow('fn_ca_diamond_economy_watch', FILE).text};
      ALTER FUNCTION public.fn_ca_diamond_economy_watch() SET lock_timeout = '2s';
      ALTER FUNCTION public.fn_ca_diamond_economy_watch() SET statement_timeout = '30s';
    `);
  }, 60_000);

  afterAll(() => db?.stop());

  beforeEach(() => {
    db.play(`
      TRUNCATE public.profiles, public.user_diamonds, public.user_diamond_balance, public.diamond_wallets,
               public.ca_mint_ledger, public.ca_diamond_house, public.poker_diamond_custody,
               public.diamond_spin_days, public.test_ticket_float, public.ca_diamond_snapshots,
               public.ca_diamond_incidents, public.diamond_transactions;
      INSERT INTO public.profiles VALUES ('${PLAYER}', 1000, false), ('${CERT}', 200, false);
      INSERT INTO public.user_diamonds VALUES ('${PLAYER}', 1000), ('${CERT}', 200);
      INSERT INTO public.user_diamond_balance VALUES ('${PLAYER}', 1000), ('${CERT}', 200);
      INSERT INTO public.diamond_wallets VALUES ('${PLAYER}', 1000), ('${CERT}', 200);
      INSERT INTO public.ca_diamond_house VALUES (1, 500);
      INSERT INTO public.ca_mint_ledger (action, asset, holder_type, holder_id, amount) VALUES
        ('mint','diamonds','player','${PLAYER}',1000),
        ('mint','diamonds','player','${CERT}',200),
        ('mint','diamonds','house',NULL,500);`);
  });

  it('BEFORE: fn_ca_diamond_health omits the broken account name and delta', () => {
    takeSnapshot();
    db.play(`UPDATE public.profiles SET diamonds = diamonds + 9 WHERE id = '${PLAYER}';`);
    expect(trialBalanceHealth()).toEqual({
      status: 'critical',
      detail: '3 account(s) do not reconcile.',
    });
  });

  describe('after the migration', () => {
    beforeAll(() => {
      db.play(MIGRATION);
      for (const fn of [
        'fn_ca_diamond_snapshot',
        'fn_ca_diamond_trial_balance',
        'fn_ca_diamond_health',
        'fn_ca_diamond_trial_balance_watch',
        'fn_ca_diamond_economy_watch',
      ]) {
        const now = db.play(`SELECT pg_get_functiondef(oid) FROM pg_proc WHERE proname = '${fn}'`);
        const later = carriedPast(FILE.slice(0, 14), fn, now);
        if (later !== now) db.play(`${later};`);
      }
    });

    it('chains snapshot -> trial_balance -> health cleanly across fixture custody, spin days, ticket float, and player activity', () => {
      takeSnapshot();
      // Fixture moves across all 3 holder-attributed arena custody types; player stakes + gets a ticket.
      db.play(`
        UPDATE public.profiles SET diamonds = diamonds - 90 WHERE id = '${CERT}';
        UPDATE public.user_diamonds SET balance = balance - 90 WHERE user_id = '${CERT}';
        UPDATE public.user_diamond_balance SET balance = balance - 90 WHERE user_id = '${CERT}';
        UPDATE public.diamond_wallets SET balance = balance - 90 WHERE user_id = '${CERT}';
        INSERT INTO public.poker_diamond_custody VALUES ('${CERT}', 30);
        INSERT INTO public.diamond_spin_days VALUES ('${CERT}', 'open', 10);
        INSERT INTO public.test_ticket_float VALUES ('${CERT}', 50);

        UPDATE public.profiles SET diamonds = diamonds - 45 WHERE id = '${PLAYER}';
        UPDATE public.user_diamonds SET balance = balance - 45 WHERE user_id = '${PLAYER}';
        UPDATE public.user_diamond_balance SET balance = balance - 45 WHERE user_id = '${PLAYER}';
        UPDATE public.diamond_wallets SET balance = balance - 45 WHERE user_id = '${PLAYER}';
        INSERT INTO public.poker_diamond_custody VALUES ('${PLAYER}', 20);
        INSERT INTO public.test_ticket_float VALUES ('${PLAYER}', 25);
      `);
      expect(takeSnapshot()).toBe(0);
      expect(trialBalanceHealth()).toEqual({
        status: 'ok',
        detail: 'Every reconciling account balances against the journal.',
      });
      expect(Number(db.play(`SELECT public.fn_ca_diamond_trial_balance_watch();`))).toBe(0);
    });

    it('names the exact broken accounts and signed deltas in fn_ca_diamond_health and aligns :32 watch', () => {
      takeSnapshot();
      db.play(`UPDATE public.profiles SET diamonds = diamonds + 9 WHERE id = '${PLAYER}';`);
      expect(trialBalanceHealth()).toEqual({
        status: 'critical',
        detail:
          '3 account(s) do not reconcile: player_diamonds (+9.00), register (+9.00), total (+9.00).',
      });
      // :32 watch files DR11 breaks for player_diamonds, register, and total (3 breaks).
      expect(Number(db.play(`SELECT public.fn_ca_diamond_trial_balance_watch();`))).toBe(3);
    });

    it('auto-supersedes prior open DR13 concentration and velocity rows when a new daily reading lands', () => {
      db.play(`
        INSERT INTO public.diamond_transactions (user_id, amount) VALUES ('${PLAYER}', 1000);
        INSERT INTO public.ca_diamond_incidents (occurred_at, rule, severity, writer, detail)
        VALUES
          (now() - interval '25 hours', 'DR13:concentration_or_velocity', 'warning', 'fn_ca_diamond_economy_watch', '{"kind":"concentration"}'::jsonb),
          (now() - interval '25 hours', 'DR13:concentration_or_velocity', 'warning', 'fn_ca_diamond_economy_watch', '{"kind":"velocity"}'::jsonb);
      `);
      const res = JSON.parse(db.play(`SELECT public.fn_ca_diamond_economy_watch()::text;`)) as {
        incidents_filed: number;
      };
      expect(res.incidents_filed).toBe(2);
      expect(
        Number(
          db.play(
            `SELECT count(*) FROM public.ca_diamond_incidents
              WHERE rule = 'DR13:concentration_or_velocity' AND resolved_at IS NULL;`
          )
        )
      ).toBe(2);
      expect(
        Number(
          db.play(
            `SELECT count(*) FROM public.ca_diamond_incidents
              WHERE rule = 'DR13:concentration_or_velocity' AND resolution LIKE 'auto: superseded by newer daily%';`
          )
        )
      ).toBe(2);
    });
  });
});
