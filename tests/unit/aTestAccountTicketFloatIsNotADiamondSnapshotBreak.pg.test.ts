import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { carriedPast } from '../helpers/laterBodies';
import { functionNow } from '../helpers/newestFunctionText';
import { PromoStory } from '../helpers/promoStory';

/**
 * A TEST ACCOUNT'S DIAMOND-VALUE TICKET FLOAT IS NOT A DIAMOND SNAPSHOT BREAK (2027-01-01).
 *
 * fn_ca_arena_diamonds() and fn_ca_diamond_trial_balance() include
 * fn_ca_diamond_value_ticket_float in arena custody, but fn_ca_diamond_snapshot()
 * omitted it from v_arena_fix (arena_fixture_diamonds). A fixture account holding an
 * issued diamond-value satellite ticket caused fn_ca_diamond_snapshot() to record a
 * false non-zero unexplained delta on the deploy gate and an opposite DR6 fixture
 * movement. Production's own function runs here on PostgreSQL.
 */
const DIR = resolve(__dirname, '../../supabase/migrations');
const FILE = readdirSync(DIR).find((f) =>
  f.endsWith('_a_test_account_ticket_float_is_not_a_diamond_snapshot_break.sql')
)!;
const MIGRATION = readFileSync(resolve(DIR, FILE), 'utf8');
const NAME = 'fn_ca_diamond_snapshot';
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const [PLAYER, CERT] = [id(1), id(2)];

describe("a test account's diamond-value ticket float is not a Diamond snapshot break", () => {
  let db: PromoStory;

  const takeSnapshot = () => Number(db.play(`SELECT COALESCE(public.${NAME}(), 0);`));
  const latestRow = () =>
    JSON.parse(
      db.play(
        `SELECT json_build_object(
           'unexplained', unexplained,
           'arena_diamonds', arena_diamonds,
           'arena_fixture_diamonds', arena_fixture_diamonds
         )::text
         FROM public.ca_diamond_snapshots
         ORDER BY id DESC LIMIT 1;`
      )
    ) as { unexplained: number | null; arena_diamonds: number; arena_fixture_diamonds: number };

  const grantTicket = (who: string, amount: number) => `
    UPDATE public.profiles SET diamonds = diamonds - ${amount} WHERE id = '${who}';
    UPDATE public.user_diamonds SET balance = balance - ${amount} WHERE user_id = '${who}';
    UPDATE public.user_diamond_balance SET balance = balance - ${amount} WHERE user_id = '${who}';
    UPDATE public.diamond_wallets SET balance = balance - ${amount} WHERE user_id = '${who}';
    INSERT INTO public.test_ticket_float VALUES ('${who}', ${amount});`;

  beforeAll(() => {
    db = PromoStory.empty();
    db.play(`
      CREATE ROLE service_role;
      CREATE TABLE public.profiles (id uuid PRIMARY KEY, diamonds numeric);
      CREATE TABLE public.user_diamonds (user_id uuid PRIMARY KEY, balance numeric);
      CREATE TABLE public.user_diamond_balance (user_id uuid PRIMARY KEY, balance int);
      CREATE TABLE public.diamond_wallets (user_id uuid PRIMARY KEY, balance int);
      CREATE TABLE public.ca_mint_ledger (action text, asset text, holder_type text, holder_id uuid, amount numeric);
      CREATE TABLE public.ca_diamond_house (id int PRIMARY KEY, balance numeric);
      CREATE TABLE public.ca_diamond_house_ledger (delta numeric);
      CREATE TABLE public.poker_diamond_custody (user_id uuid, balance numeric);
      CREATE TABLE public.diamond_spin_days (owner_id uuid, status text, pending_diamonds numeric);
      CREATE TABLE public.test_ticket_float (holder_id uuid, value numeric);
      CREATE TABLE public.diamond_transactions (user_id uuid, amount numeric, created_at timestamptz DEFAULT now());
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
      CREATE TABLE public.test_incidents (rule text, severity text, amount numeric);
      CREATE FUNCTION public.fn_ca_is_fixture_account(uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT $1 = '${CERT}' $$;
      CREATE FUNCTION public.fn_ca_is_cert_account(uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT $1 = '${CERT}' $$;
      CREATE FUNCTION public.fn_ca_diamond_value_ticket_float(p_user_id uuid DEFAULT NULL) RETURNS numeric LANGUAGE sql STABLE AS $$
        SELECT COALESCE(sum(value), 0)::numeric FROM public.test_ticket_float WHERE p_user_id IS NULL OR holder_id = p_user_id $$;
      CREATE FUNCTION public.fn_ca_arena_diamonds() RETURNS numeric LANGUAGE sql STABLE AS $$
        SELECT COALESCE((SELECT sum(balance) FROM public.poker_diamond_custody), 0)::numeric
             + COALESCE((SELECT sum(pending_diamonds) FROM public.diamond_spin_days WHERE status = 'open'), 0)::numeric
             + public.fn_ca_diamond_value_ticket_float(NULL) $$;
      CREATE FUNCTION public.fn_ca_diamond_incident(
        p_rule text, p_sev text, p_uid uuid, p_amt numeric, p_writer text, p_detail jsonb
      ) RETURNS void LANGUAGE sql AS $$
        INSERT INTO public.test_incidents VALUES (p_rule, p_sev, p_amt) $$;
      CREATE FUNCTION public.fn_ca_raise_drift_incident(
        text, text, text, text, numeric, numeric, numeric, text, text,
        uuid, uuid, uuid, uuid, uuid, uuid, uuid, uuid, uuid, text, boolean, jsonb
      ) RETURNS void LANGUAGE sql AS $$
        INSERT INTO public.test_incidents VALUES ('drift', $3, $5) $$;
      ${functionNow('fn_ca_arena_fixture_diamonds').text};
      ${functionNow(NAME, FILE).text};
      REVOKE ALL ON FUNCTION public.${NAME}() FROM PUBLIC;
      GRANT EXECUTE ON FUNCTION public.${NAME}() TO service_role;`);
  }, 60_000);

  afterAll(() => db?.stop());

  beforeEach(() => {
    db.play(`
      TRUNCATE public.profiles, public.user_diamonds, public.user_diamond_balance, public.diamond_wallets,
               public.ca_mint_ledger, public.ca_diamond_house, public.poker_diamond_custody,
               public.diamond_spin_days, public.test_ticket_float, public.ca_diamond_snapshots,
               public.test_incidents;
      INSERT INTO public.profiles VALUES ('${PLAYER}', 1000), ('${CERT}', 100);
      INSERT INTO public.user_diamonds VALUES ('${PLAYER}', 1000), ('${CERT}', 100);
      INSERT INTO public.user_diamond_balance VALUES ('${PLAYER}', 1000), ('${CERT}', 100);
      INSERT INTO public.diamond_wallets VALUES ('${PLAYER}', 1000), ('${CERT}', 100);
      INSERT INTO public.ca_diamond_house VALUES (1, 500);
      INSERT INTO public.ca_mint_ledger VALUES
        ('mint','diamonds','player','${PLAYER}',1000),
        ('mint','diamonds','player','${CERT}',100),
        ('mint','diamonds','house',NULL,500);`);
  });

  it('BEFORE: a fixture diamond-value ticket causes a false unexplained break', () => {
    takeSnapshot();
    db.play(grantTicket(CERT, 50));
    expect(takeSnapshot()).toBe(50);
    expect(latestRow()).toEqual({
      unexplained: 50,
      arena_diamonds: 50,
      arena_fixture_diamonds: 0,
    });
  });

  describe('after the migration', () => {
    beforeAll(() => {
      db.play(MIGRATION);
      const now = db.play(`SELECT pg_get_functiondef(oid) FROM pg_proc WHERE proname = '${NAME}'`);
      const later = carriedPast(FILE.slice(0, 14), NAME, now);
      if (later !== now) db.play(`${later};`);
    });

    it('a fixture diamond-value ticket records in arena_fixture_diamonds with 0 unexplained', () => {
      takeSnapshot();
      db.play(grantTicket(CERT, 50));
      expect(takeSnapshot()).toBe(0);
      expect(latestRow()).toEqual({
        unexplained: 0,
        arena_diamonds: 50,
        arena_fixture_diamonds: 50,
      });
      expect(Number(db.play(`SELECT count(*) FROM public.test_incidents;`))).toBe(0);
    });

    it('a player diamond-value ticket beside a fixture ticket keeps unexplained at 0', () => {
      takeSnapshot();
      db.play(grantTicket(PLAYER, 80) + grantTicket(CERT, 50));
      expect(takeSnapshot()).toBe(0);
      expect(latestRow()).toEqual({
        unexplained: 0,
        arena_diamonds: 130,
        arena_fixture_diamonds: 50,
      });
    });

    it('a real unregistered player balance jump still reports unexplained beside a fixture ticket', () => {
      takeSnapshot();
      db.play(grantTicket(CERT, 50));
      db.play(`
        UPDATE public.profiles SET diamonds = diamonds + 7 WHERE id = '${PLAYER}';
        UPDATE public.user_diamonds SET balance = balance + 7 WHERE user_id = '${PLAYER}';
        UPDATE public.user_diamond_balance SET balance = balance + 7 WHERE user_id = '${PLAYER}';
        UPDATE public.diamond_wallets SET balance = balance + 7 WHERE user_id = '${PLAYER}';`);
      expect(takeSnapshot()).toBe(7);
    });

    it('a fixture direct balance jump still files DR6 while player unexplained stays 0', () => {
      takeSnapshot();
      db.play(grantTicket(CERT, 50));
      db.play(`
        UPDATE public.profiles SET diamonds = diamonds + 5 WHERE id = '${CERT}';
        UPDATE public.user_diamonds SET balance = balance + 5 WHERE user_id = '${CERT}';
        UPDATE public.user_diamond_balance SET balance = balance + 5 WHERE user_id = '${CERT}';
        UPDATE public.diamond_wallets SET balance = balance + 5 WHERE user_id = '${CERT}';`);
      expect(takeSnapshot()).toBe(0);
      expect(
        db.play(
          `SELECT rule || ':' || amount::text FROM public.test_incidents WHERE rule = 'DR6:fixture_harness_unregistered_movement';`
        )
      ).toBe('DR6:fixture_harness_unregistered_movement:5');
    });
  });
});
