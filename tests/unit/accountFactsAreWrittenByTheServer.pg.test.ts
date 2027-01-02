import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { carriedPast } from '../helpers/laterBodies';
import { migrationCorpus } from '../helpers/migrationCorpus';
import { newestFunction } from '../helpers/promoRulesToday';
import { startScratchDatabase, type ScratchDatabase } from '../helpers/scratchDatabase';

/**
 * ACCOUNT FACTS ARE WRITTEN BY THE SERVER (2027-01-02), on real PostgreSQL, as an ordinary signed-in player, with
 * production's own profile guard, age gate and hand counter.
 */
const MIG = migrationCorpus().find((m) =>
  m.name.endsWith('_account_facts_are_written_by_the_server.sql')
)!;
const GATE = 'public.fn_protect_profile_username_and_gate()';
const INSTALLED = (
  JSON.parse(
    readFileSync(
      resolve(__dirname, '../../scripts/ci/fixtures/account-facts/preimages.json'),
      'utf8'
    )
  ) as Record<string, string>
)[GATE];

const P = 'a0000000-0000-4000-8000-000000000001';
const DATED = 'a0000000-0000-4000-8000-000000000002';
const NEW_PLAYER = 'a0000000-0000-4000-8000-000000000003';
let db: ScratchDatabase;
const one = (column: string, id = P) =>
  db.sql(`SELECT ${column} FROM public.profiles WHERE id='${id}'`);

beforeAll(() => {
  db = startScratchDatabase('account-facts');
  db.sql(`
    CREATE TABLE public.profiles (id uuid PRIMARY KEY, username text, alias text, full_name text, phone text, bio text,
      social_profile_completed boolean DEFAULT false, created_at timestamptz, total_hands_played integer DEFAULT 0,
      birthday date, birth_year integer, age_verified boolean, age_verified_at timestamptz, updated_at timestamptz);
    ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
    CREATE POLICY own ON public.profiles TO authenticated USING (auth.uid()=id) WITH CHECK (auth.uid()=id);
    GRANT SELECT, INSERT, UPDATE ON public.profiles TO authenticated;
    GRANT ALL ON public.profiles TO service_role;
    CREATE POLICY sees ON public.profiles FOR SELECT TO service_role USING (true);
    CREATE FUNCTION public.is_reserved_username(text) RETURNS boolean LANGUAGE sql AS 'SELECT false';
    CREATE TABLE public.player_stats (user_id uuid, club_id uuid, hands_played integer);
    GRANT ALL ON public.player_stats TO service_role;
    CREATE FUNCTION public.fn_ca_launch_accounting_actor(uuid) RETURNS boolean LANGUAGE sql AS 'SELECT false';
    CREATE TABLE public.ca_launch_profile_hand_baselines (user_id uuid, operation_id uuid, hand_offset integer,
      restored_scope_hands integer, captured_at timestamptz);
    CREATE TABLE public.ca_launch_reset_operations (operation_id uuid, state text);
    CREATE TABLE public.premium_feature_access (id uuid DEFAULT gen_random_uuid(), user_id uuid, feature text);
    ALTER TABLE public.premium_feature_access ENABLE ROW LEVEL SECURITY;
    CREATE POLICY "Users can insert own premium access" ON public.premium_feature_access FOR INSERT
      WITH CHECK (auth.uid()=user_id);
    CREATE POLICY "Users can view own premium access" ON public.premium_feature_access FOR SELECT USING (auth.uid()=user_id);
    GRANT SELECT, UPDATE, DELETE ON public.premium_feature_access TO anon, authenticated;
    ${INSTALLED};
    REVOKE ALL ON FUNCTION ${GATE} FROM PUBLIC;
    CREATE TRIGGER trg_protect_profile_username_and_gate BEFORE INSERT OR UPDATE ON public.profiles
      FOR EACH ROW EXECUTE FUNCTION public.fn_protect_profile_username_and_gate();
    ${newestFunction('public.fn_set_my_birthday')};
    GRANT EXECUTE ON FUNCTION public.fn_set_my_birthday(date) TO authenticated;
    ${newestFunction('public.fn_sync_profile_total_hands')};
    CREATE TRIGGER hands AFTER INSERT OR UPDATE OF hands_played ON public.player_stats
      FOR EACH ROW EXECUTE FUNCTION public.fn_sync_profile_total_hands();
    INSERT INTO public.profiles(id,username,full_name,phone,created_at,total_hands_played,birthday) VALUES
      ('${P}','alice','Alice','5125550100','2027-01-01 12:00Z',12,NULL),
      ('${DATED}','bob','Bob','5125550101','2026-06-01 12:00Z',40,'1980-05-06');
  `);
}, 120_000);
afterAll(() => db?.stop());

it('starts from the guard production ran on 2027-01-02, and before the change a player could edit the facts', () => {
  expect(createHash('md5').update(INSTALLED).digest('hex')).toBe(
    'ecdd0802b716bf8beee94924d13e9ca4'
  );
  db.asPlayer(
    P,
    `BEGIN; UPDATE public.profiles SET created_at='2020-01-01', total_hands_played=9 WHERE id='${P}';
     DO $$ BEGIN ASSERT (SELECT created_at FROM public.profiles WHERE id='${P}')='2020-01-01'; END $$; ROLLBACK;`
  );
});

describe('after the correction', () => {
  beforeAll(() => void db.sql(MIG.sql));

  it.each([
    ['the sign-up date', `created_at='2020-01-01'`],
    ['the sign-up date, cleared', `created_at=NULL`],
    ['lifetime hands', `total_hands_played=9000`],
  ])('refuses a changed value: %s', (_name, set) => {
    expect(() => db.asPlayer(P, `UPDATE public.profiles SET ${set} WHERE id='${P}';`)).toThrow(
      /Set By The Server/
    );
  });

  it('a page that saves the whole row back still saves', () => {
    db.asPlayer(
      DATED,
      `UPDATE public.profiles SET username='bob', full_name='Bobby', bio='hello', phone='5125550101',
         created_at='2026-06-01 12:00Z', total_hands_played=40, birthday='1980-05-06', updated_at=now() WHERE id='${DATED}';`
    );
    expect(one('full_name', DATED)).toBe('Bobby');
    // Edit Profile sends null for a date it did not load: the row keeps its own.
    db.asPlayer(
      DATED,
      `UPDATE public.profiles SET bio='again', birthday=NULL WHERE id='${DATED}';`
    );
    expect(one(`bio||'/'||birthday`, DATED)).toBe('again/1980-05-06');
  });

  it('a first birthday from Edit Profile meets the age gate rule, and is set once', () => {
    const set = (date: string, id = P) =>
      db.asPlayer(id, `UPDATE public.profiles SET birthday=${date} WHERE id='${id}';`);
    expect(() => set(`(CURRENT_DATE - interval '18 years' + interval '1 day')::date`)).toThrow(
      /18 Or Older/
    );
    expect(() => set(`CURRENT_DATE+1`)).toThrow(/Not A Valid Date/);
    expect(() => set(`DATE '1899-12-31'`)).toThrow(/Not A Valid Date/);
    expect(() => set(`DATE '1990-01-01'`, DATED)).toThrow(/Already Set/);
    set(`(CURRENT_DATE - interval '18 years')::date`);
    expect(one('birthday IS NOT NULL')).toBe('t');
    expect(() => set(`DATE '1990-01-01'`)).toThrow(/Already Set/);
  });

  it('the age gate, the hand counter, the server and account creation still pass', () => {
    db.sql(`UPDATE public.profiles SET birthday=NULL WHERE id='${P}'`);
    expect(db.asPlayer(P, `SELECT public.fn_set_my_birthday('1990-02-03')->>'ok';`)).toBe('true');
    expect(one(`birthday||'/'||age_verified`)).toBe('1990-02-03/true');
    // Hands are counted by a trigger that runs whoever wrote the statistics.
    db.sql(`SET ROLE service_role; INSERT INTO public.player_stats VALUES ('${P}',NULL,77);`);
    expect(one('total_hands_played')).toBe('77');
    // Staff correct a mistyped date through the server.
    db.sql(
      `SET ROLE service_role; UPDATE public.profiles SET birthday='1985-01-01' WHERE id='${DATED}';`
    );
    expect(one('birthday', DATED)).toBe('1985-01-01');
    db.asPlayer(
      NEW_PLAYER,
      `INSERT INTO public.profiles(id,username,created_at,total_hands_played) VALUES ('${NEW_PLAYER}','carol','2020-01-01',500);`
    );
    expect(
      one(`(created_at>now()-interval '1 minute')::text||total_hands_played`, NEW_PLAYER)
    ).toBe('true0');
  });

  it('a pass is written by the server only', () => {
    for (const statement of [
      `INSERT INTO public.premium_feature_access(user_id,feature) VALUES ('${P}','x')`,
      `UPDATE public.premium_feature_access SET feature='y'`,
      `DELETE FROM public.premium_feature_access`,
    ])
      expect(() => db.asPlayer(P, `${statement};`)).toThrow(/permission denied/);
    expect(
      db.sql(
        `SELECT count(*) FROM pg_policy WHERE polrelid='public.premium_feature_access'::regclass`
      )
    ).toBe('1');
  });

  it('refuses a second install, and no later migration drops the checks', () => {
    expect(() => db.sql(MIG.sql)).toThrow(/is not the pinned text/);
    const today = carriedPast(
      MIG.name.slice(0, 14),
      'fn_protect_profile_username_and_gate',
      db.sql(`SELECT pg_get_functiondef('${GATE}'::regprocedure)`)
    );
    expect(today).toContain('NEW.created_at IS DISTINCT FROM OLD.created_at');
    expect(today).toContain('NEW.total_hands_played IS DISTINCT FROM OLD.total_hands_played');
    expect(today).toContain("'Your Birthday Is Already Set And Cannot Be Changed Here.'");
  });
});
