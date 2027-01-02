import { afterAll, beforeAll, expect, it } from 'vitest';
import { migrationCorpus } from '../helpers/migrationCorpus';
import { newestFunction } from '../helpers/promoRulesToday';
import { startScratchDatabase, type ScratchDatabase } from '../helpers/scratchDatabase';

/** SHARE ROWS ARE WRITTEN BY THE SERVER (2027-01-02), on real PostgreSQL, as an ordinary signed-in player. */
const MIG = migrationCorpus().find((m) =>
  m.name.endsWith('_share_rows_are_written_by_the_server.sql')
)!;
const P = 'a0000000-0000-4000-8000-000000000001';
const POST = 'b0000000-0000-4000-8000-000000000001';
let db: ScratchDatabase;

beforeAll(() => {
  db = startScratchDatabase('share-rows');
  db.sql(`
    CREATE TABLE public.share_events (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), post_id uuid NOT NULL,
      user_id uuid NOT NULL, destination text NOT NULL, platform text, created_at timestamptz NOT NULL DEFAULT now());
    ALTER TABLE public.share_events ENABLE ROW LEVEL SECURITY;
    CREATE POLICY share_events_insert_own ON public.share_events FOR INSERT WITH CHECK (auth.uid()=user_id);
    CREATE POLICY share_events_select_all ON public.share_events FOR SELECT USING (true);
    GRANT ALL ON public.share_events TO anon, authenticated, service_role;
    CREATE TABLE public.share_streak_rewards (user_id uuid, reward_day date, streak_length integer,
      diamonds_awarded integer, UNIQUE (user_id, reward_day));
    CREATE TABLE public.paid (reference_id text PRIMARY KEY, amount bigint);
    -- Production's wallet door pays a reference once.
    CREATE FUNCTION public.add_diamonds_to_balance(p_user_id uuid, p_amount bigint, p_type text, p_description text,
      p_reference_id text) RETURNS jsonb LANGUAGE sql AS $f$
      INSERT INTO public.paid VALUES (p_reference_id, p_amount) ON CONFLICT DO NOTHING; SELECT '{"success":true}'::jsonb $f$;
    CREATE FUNCTION public.fn_sync_share_streak_multiplier(uuid) RETURNS void LANGUAGE sql AS '';
    CREATE SCHEMA extensions;
    ${newestFunction('public.fn_award_share_streak_diamonds')};
  `);
  db.sql(MIG.sql);
}, 120_000);
afterAll(() => db?.stop());

it('a player reads shares and writes none', () => {
  for (const statement of [
    `INSERT INTO public.share_events(post_id,user_id,destination) VALUES ('${POST}','${P}','copy')`,
    `UPDATE public.share_events SET created_at=now()`,
    `DELETE FROM public.share_events`,
  ])
    expect(() => db.asPlayer(P, `${statement};`)).toThrow(/permission denied/);
  expect(db.asPlayer(P, `SELECT count(*) FROM public.share_events;`)).toBe('0');
});

it('the server records a share with the time of the share, and a day counts once', () => {
  const share = () =>
    db.sql(
      `SET ROLE service_role; INSERT INTO public.share_events(post_id,user_id,destination) VALUES ('${POST}','${P}','copy')
       RETURNING created_at > now() - interval '1 minute';`
    );
  const award = () =>
    JSON.parse(db.sql(`SELECT public.fn_award_share_streak_diamonds('${P}')`)) as {
      awarded: boolean;
      streak_days: number;
    };
  expect(share()).toBe('t');
  expect(share()).toBe('t');
  expect(share()).toBe('t');
  expect(award()).toMatchObject({ awarded: false, streak_days: 1 });
  // Two earlier days, so today is the third: many shares today still pay the milestone once.
  db.sql(`INSERT INTO public.share_events(post_id,user_id,destination,created_at)
    SELECT '${POST}','${P}','copy',now()-make_interval(days=>d) FROM generate_series(1,2) d`);
  expect(award()).toMatchObject({ awarded: true, streak_days: 3 });
  share();
  award();
  expect(db.sql(`SELECT count(*)||'/'||sum(amount) FROM public.paid`)).toBe('1/50');
});

it('no later migration gives the browser the table back', () => {
  for (const later of migrationCorpus().filter(
    (m) => m.name > MIG.name && m.sql.includes('share_events')
  )) {
    const sql = later.sql.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ');
    expect(sql, later.name).not.toMatch(
      /GRANT [^;]*(INSERT|UPDATE|DELETE|ALL)[^;]* ON [^;]*\bshare_events\b[^;]* TO [^;]*(anon|authenticated|PUBLIC)/i
    );
    expect(sql, later.name).not.toMatch(
      /CREATE POLICY [^;]* ON (public\.)?share_events [^;]*FOR (INSERT|UPDATE|DELETE|ALL)/i
    );
  }
});
