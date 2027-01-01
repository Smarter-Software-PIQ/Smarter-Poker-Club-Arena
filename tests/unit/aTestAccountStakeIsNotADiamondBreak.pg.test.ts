import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { carriedPast } from '../helpers/laterBodies';
import { functionNow } from '../helpers/newestFunctionText';
import { PromoStory } from '../helpers/promoStory';

/**
 * A TEST ACCOUNT'S STAKE IS NOT A DIAMOND BREAK (2027-01-01, alert 467231).
 *
 * The trial balance's total row left the test accounts out of the player balances and counted
 * their arena stakes, so a certification account with 2 Diamonds in an open spins day paged the
 * owner that the books did not reconcile. Production's own function runs here on PostgreSQL.
 */
const DIR = resolve(__dirname, '../../supabase/migrations');
const FILE = readdirSync(DIR).find((f) =>
  f.endsWith('_a_test_account_stake_is_not_a_diamond_break.sql')
)!;
const MIGRATION = readFileSync(resolve(DIR, FILE), 'utf8');
const NAME = 'fn_ca_diamond_trial_balance';
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const [PLAYER, CERT] = [id(1), id(2)];

describe("a test account's stake is not a Diamond break", () => {
  let db: PromoStory;
  /** difference of each reconciling row, as the hourly health check reads them. */
  const apart = () =>
    Object.fromEntries(
      db
        .play(
          `SELECT account || '=' || COALESCE(difference::numeric(20,0)::text, 'unknown')
             FROM public.${NAME}(now() - interval '75 minutes')
            WHERE account IN ('player_diamonds','fixture_accounts','diamond_house','register','total')`
        )
        .split('\n')
        .map((row) => row.split('='))
    );
  const row = (account: string, column: string) =>
    Number(db.play(`SELECT ${column} FROM public.${NAME}() WHERE account = '${account}'`));
  const all = (differences: Partial<Record<string, string>> = {}) => ({
    player_diamonds: '0',
    fixture_accounts: '0',
    diamond_house: '0',
    register: '0',
    total: '0',
    ...differences,
  });
  const stake = (who: string, amount: number) =>
    `UPDATE public.profiles SET diamonds = diamonds - ${amount} WHERE id = '${who}';
     INSERT INTO public.diamond_spin_days VALUES ('${who}', 'open', ${amount});`;
  const snapshot = (fixtureSplit = true) =>
    `INSERT INTO public.ca_diamond_snapshots (taken_at, profile_diamonds, fixture_diamonds, register_supply, register_fixture,
       house_balance, house_register, house_ledger_total, arena_diamonds, arena_fixture_diamonds)
     SELECT now() - interval '25 minutes', (SELECT sum(diamonds) FROM public.profiles),
       ${fixtureSplit ? `(SELECT diamonds FROM public.profiles WHERE id = '${CERT}')` : 'NULL'},
       (SELECT sum(amount) FROM public.ca_mint_ledger WHERE holder_type = 'player'),
       ${fixtureSplit ? `(SELECT sum(amount) FROM public.ca_mint_ledger WHERE holder_id = '${CERT}')` : 'NULL'},
       500, 500, 0, public.fn_ca_arena_diamonds(),
       ${fixtureSplit ? `(SELECT COALESCE(sum(pending_diamonds), 0) FROM public.diamond_spin_days WHERE owner_id = '${CERT}')` : 'NULL'};`;

  beforeAll(() => {
    db = PromoStory.empty();
    db.play(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE TABLE public.profiles (id uuid PRIMARY KEY, diamonds numeric);
      CREATE TABLE public.ca_diamond_house (id int, balance numeric);
      CREATE TABLE public.ca_diamond_house_ledger (delta numeric, at timestamptz);
      CREATE TABLE public.ca_mint_ledger (action text, asset text, holder_type text, holder_id uuid, amount numeric, created_at timestamptz DEFAULT now());
      CREATE TABLE public.poker_diamond_custody (user_id uuid, balance bigint);
      CREATE TABLE public.diamond_spin_days (owner_id uuid, status text, pending_diamonds bigint);
      CREATE TABLE public.diamond_transactions (amount numeric, created_at timestamptz, counterparty text, issuance_class text);
      CREATE TABLE public.ca_diamond_journal_archive (amount numeric, created_at timestamptz);
      CREATE TABLE public.diamond_debts (amount numeric, settled_at timestamptz);
      CREATE TABLE public.diamond_reward_budgets (period text, engine text, budget_diamonds numeric);
      CREATE TABLE public.user_diamonds (user_id uuid, balance numeric);
      CREATE TABLE public.user_diamond_balance (user_id uuid, balance int);
      CREATE TABLE public.diamond_wallets (user_id uuid, balance int);
      CREATE TABLE public.ca_diamond_snapshots (id bigserial, taken_at timestamptz, profile_diamonds numeric, fixture_diamonds numeric,
        register_supply numeric, register_fixture numeric, house_balance numeric, house_register numeric, house_ledger_total numeric,
        arena_diamonds numeric, arena_fixture_diamonds numeric);
      CREATE FUNCTION public.fn_ca_is_fixture_account(uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT $1 = '${CERT}' $$;
      CREATE FUNCTION public.fn_ca_diamond_engine_spent(text, text) RETURNS numeric LANGUAGE sql STABLE AS $$ SELECT 0::numeric $$;
      CREATE FUNCTION public.fn_ca_diamond_value_ticket_float(uuid) RETURNS numeric LANGUAGE sql STABLE AS $$ SELECT 0::numeric $$;
      CREATE FUNCTION public.fn_ca_mint_supply(text) RETURNS numeric LANGUAGE sql STABLE AS $$
        SELECT COALESCE(sum(CASE WHEN action = 'mint' THEN amount ELSE -amount END), 0) FROM public.ca_mint_ledger WHERE asset = $1 $$;
      CREATE FUNCTION public.fn_ca_arena_diamonds() RETURNS numeric LANGUAGE sql STABLE AS $$
        SELECT COALESCE((SELECT sum(balance) FROM public.poker_diamond_custody), 0)
             + COALESCE((SELECT sum(pending_diamonds) FROM public.diamond_spin_days WHERE status = 'open'), 0) $$;
      ${functionNow('fn_ca_arena_fixture_diamonds').text};
      ${functionNow(NAME, FILE).text};
      REVOKE ALL ON FUNCTION public.${NAME}(timestamptz) FROM PUBLIC;
      GRANT EXECUTE ON FUNCTION public.${NAME}(timestamptz) TO service_role;`);
  }, 60_000);
  afterAll(() => db?.stop());
  beforeEach(() => {
    db.play(`
      TRUNCATE public.profiles, public.ca_mint_ledger, public.ca_diamond_house, public.diamond_spin_days, public.ca_diamond_snapshots;
      INSERT INTO public.profiles VALUES ('${PLAYER}', 1000), ('${CERT}', 100);
      INSERT INTO public.ca_diamond_house VALUES (1, 500);
      INSERT INTO public.ca_mint_ledger VALUES ('mint','diamonds','player','${PLAYER}',1000), ('mint','diamonds','player','${CERT}',100),
        ('mint','diamonds','house',NULL,500);`);
  });

  it('BEFORE: the 12:35Z alert. Nothing is missing, and the total reads 2 apart', () => {
    db.play(snapshot() + stake(CERT, 2));
    expect(apart()).toEqual(all({ total: '2' }));
  });

  describe('after the migration', () => {
    beforeAll(() => {
      db.play(MIGRATION);
      const now = db.play(`SELECT pg_get_functiondef(oid) FROM pg_proc WHERE proname = '${NAME}'`);
      const later = carriedPast(FILE.slice(0, 14), NAME, now);
      if (later !== now) db.play(`${later};`);
    });

    it('a test account that stakes, or is paid out, moves nothing', () => {
      db.play(snapshot() + stake(CERT, 2));
      expect(apart()).toEqual(all());
      db.play('TRUNCATE public.ca_diamond_snapshots;' + snapshot());
      db.play(`UPDATE public.diamond_spin_days SET status = 'settled';
               UPDATE public.profiles SET diamonds = diamonds + 2 WHERE id = '${CERT}';`);
      expect(apart()).toEqual(all());
    });

    it("a player's stake still balances, and is still in the total", () => {
      db.play(snapshot() + stake(PLAYER, 40) + stake(CERT, 2));
      expect(apart()).toEqual(all());
      expect(row('total', 'balance_now')).toBe(1500);
      expect(row('arena_wallets', 'balance_now')).toBe(42);
    });

    it('a real break still reaches the total, whoever is staking beside it', () => {
      db.play(snapshot() + stake(CERT, 2));
      db.play(`UPDATE public.profiles SET diamonds = diamonds + 7 WHERE id = '${PLAYER}';`);
      expect(apart()).toEqual(all({ player_diamonds: '7', register: '7', total: '7' }));
      db.play(`UPDATE public.ca_diamond_house SET balance = balance - 3;`);
      expect(apart()).toEqual(
        all({ player_diamonds: '7', diamond_house: '-3', register: '4', total: '4' })
      );
      // Diamonds that leave a player's stake and reach nobody.
      db.play(`INSERT INTO public.diamond_spin_days VALUES ('${PLAYER}', 'open', -7);`);
      expect(apart()).toEqual(all({ diamond_house: '-3', register: '-3', total: '-3' }));
    });

    it('a test account written past the register is still said, on its own row', () => {
      db.play(snapshot());
      db.play(`UPDATE public.profiles SET diamonds = diamonds + 5 WHERE id = '${CERT}';`);
      expect(apart()).toEqual(all({ fixture_accounts: '5', register: '5' }));
    });

    it('a snapshot without the split counts everybody, as before, and none is unknown', () => {
      db.play(snapshot(false) + stake(CERT, 2));
      expect(apart()).toEqual(all({ fixture_accounts: 'unknown' }));
      db.play('TRUNCATE public.ca_diamond_snapshots;');
      expect(apart().total).toBe('unknown');
    });
  });
});
