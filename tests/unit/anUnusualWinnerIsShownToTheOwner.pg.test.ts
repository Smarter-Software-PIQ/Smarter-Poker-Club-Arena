import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ANN,
  BOB,
  CAT,
  CLUB,
  club,
  CO_OWNER,
  HORSES,
  OTHER_CLUB,
  OWNER,
  person,
  TABLE,
  type Club,
} from '../helpers/clubHorsesDb';

/**
 * A PLAYER WHO WINS FAR MORE FROM BORROWED HORSES THAN PLAY EXPLAINS IS SHOWN TO THE OWNER (owner order, 2027-01-02), on real
 * PostgreSQL: the migration as shipped, edited into the daily scan and the review door exactly as production holds them.
 */
const read = (file: string) =>
  readFileSync(resolve(__dirname, '../../supabase/migrations', file), 'utf8');
const MIGRATION = read(
  '20270102063635_a_player_who_wins_far_more_from_borrowed_horses_than_play_ex.sql'
);
/** One function's text out of the migration that wrote it. */
const body = (file: string, name: string) => {
  const sql = read(file);
  const from = sql.slice(sql.lastIndexOf(`CREATE OR REPLACE FUNCTION public.${name}(`));
  const quote = from.match(/AS\s+(\$\w*\$)/)![1];
  const start = from.indexOf(quote) + quote.length;
  return `${from.slice(0, from.indexOf(quote, start) + quote.length)};`;
};
/** The anchored edit a later migration made to it, as shipped. */
const edit = (file: string) =>
  read(file).match(
    /DO (\$\w+\$)\nDECLARE(?:(?!\nDO \$)[\s\S])*?c_new constant text[\s\S]*?\1;/
  )![0];
const SCAN = [
  body(
    '20261110152729_collusion_scan_index_plan_conservation_and_operational_alert.sql',
    'fn_ca_collusion_scan'
  ),
  edit('20261110234905_the_collusion_pair_flow_reads_the_window.sql'),
  edit('20261222171903_the_daily_collusion_scan_skips_a_horse_pair.sql'),
].join('\n');
const REVIEW = body(
  '20260903170000_an_integrity_decision_is_written_down.sql',
  'fn_review_anti_cheat_flag'
);

const estate = (email = 'owner@example.test') => {
  const c = club();
  c.engine(`UPDATE public.profiles SET email = '${email}' WHERE id = '${OWNER}';
    CREATE TABLE public.ca_hand_facts(hand_id uuid, user_id uuid, club_id uuid, table_id uuid, tournament_id uuid, played_at timestamptz, big_blind numeric, PRIMARY KEY (hand_id, user_id));
    CREATE TABLE public.ca_hand_transfers(hand_id uuid, winner_id uuid, loser_id uuid, amount numeric, played_at timestamptz, club_id uuid, table_id uuid, PRIMARY KEY (hand_id, winner_id, loser_id));
    CREATE TABLE public.ca_detector_registry(source text, status text);
    INSERT INTO public.ca_detector_registry VALUES ('fn_ca_collusion_scan','retired');
    CREATE TABLE public.ca_collusion_signals(id bigserial, detected_at timestamptz DEFAULT now(), window_days int, user_a uuid, user_b uuid, hands_together int, gross_flow numeric, net_flow numeric, direction_ratio numeric, both_cert boolean, detail jsonb);
    CREATE TABLE public.anti_cheat_flags(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), player_id uuid, club_id uuid, table_id uuid, reason text, reviewed_by uuid, reviewed_at timestamptz, review_notes text, flagged_at timestamptz DEFAULT now(), created_at timestamptz DEFAULT now(),
      flag_type text CHECK (flag_type IN ('ip_conflict','multi_account','downline_limit','gps_proximity','emulator','bot_timing','bot_pattern','bot_speed','collusion','rate_limit','manual')),
      severity text CHECK (severity IN ('low','medium','high','critical')), status text DEFAULT 'open' CHECK (status IN ('open','reviewed','dismissed','actioned')));
    CREATE TABLE public.anti_cheat_events(id uuid DEFAULT gen_random_uuid(), event_type text, player_id uuid, club_id uuid, table_id uuid, details jsonb, triggered_by text, created_at timestamptz DEFAULT now());
    CREATE FUNCTION public.fn_ca_is_cert_account(uuid) RETURNS boolean LANGUAGE sql STABLE AS 'SELECT false';
    CREATE FUNCTION public.fn_is_platform_admin() RETURNS boolean LANGUAGE sql STABLE AS 'SELECT false';
    CREATE FUNCTION public.fn_ca_can_review_integrity(p_club uuid) RETURNS boolean LANGUAGE sql STABLE AS $f$
      SELECT coalesce(public.fn_club_bank_role(p_club) IN ('owner','co_owner','admin'), false) $f$;
    ${SCAN}
    ${REVIEW}
    GRANT EXECUTE ON FUNCTION public.fn_review_anti_cheat_flag(uuid,uuid,text,text) TO authenticated;
    ${MIGRATION}
    INSERT INTO smarter_private.club_horse_visits(club_id, horse_id, table_id, status, lent, returned, opened_at, closed_at) VALUES
      ('${CLUB}','${HORSES[0]}','${TABLE}','closed',9000,1,now() - interval '5 days',now() - interval '1 hour'),
      ('${CLUB}','${HORSES[1]}','${TABLE}','closed',9000,1,now() - interval '5 days',now() - interval '1 hour');`);
  return c;
};
/** n hands at 1/2 between one player and one Horse; won is the chips he takes from it in hand g (less than nothing: loses). */
const play = (
  c: Club,
  player: string,
  n: number,
  won: string,
  { horse = HORSES[0], where = CLUB, at = `now() - interval '2 days'` } = {}
) =>
  c.engine(`WITH h AS (SELECT gen_random_uuid() AS id, (${won})::numeric AS won FROM generate_series(1, ${n}) g),
      f AS (INSERT INTO public.ca_hand_facts SELECT h.id, u, '${where}', '${TABLE}', NULL, ${at}, 2 FROM h, unnest(ARRAY['${player}','${horse}']::uuid[]) u)
    INSERT INTO public.ca_hand_transfers SELECT id, CASE WHEN won > 0 THEN '${player}' ELSE '${horse}' END::uuid, CASE WHEN won > 0 THEN '${horse}' ELSE '${player}' END::uuid,
      abs(won), ${at}, '${where}', '${TABLE}' FROM h WHERE won <> 0;`);
const scan = (c: Club) => JSON.parse(c.engine(`SELECT public.fn_ca_collusion_scan(7);`));
const flags = (c: Club) =>
  c
    .engine(
      `SELECT player_id || '|' || flag_type || '|' || severity || '|' || status || '|' || reason FROM public.anti_cheat_flags ORDER BY flagged_at, 1;`
    )
    .split('\n')
    .filter(Boolean);

describe('the daily scan looks at clubs that borrow Horses', () => {
  it('a player who takes chips from them hand after hand is shown to the owner once, in words that accuse nobody', () => {
    const c = estate();
    play(c, ANN, 300, '5 + (g % 3)'); // about 3 big blinds from a Horse every hand
    expect(scan(c)).toMatchObject({ ok: true });
    expect(flags(c)).toEqual([
      `${ANN}|manual|low|open|Won 1,800 Chips From Borrowed Horses Over 300 Hands In 7 Days. That Is More Than A Good Run Usually Explains, And It May Still Be One. Look At The Hands Before Deciding Anything.`,
    ]);
    scan(c);
    expect(flags(c)).toHaveLength(1);
  });

  it('an ordinary winner is not: a big pot, a hot week, a strong player, a short session', () => {
    const c = estate();
    play(c, ANN, 400, `CASE WHEN g % 100 = 0 THEN 400 WHEN g % 2 = 0 THEN 3 ELSE -3 END`); // four doubled stacks: 800 big blinds up
    play(c, BOB, 2000, `CASE WHEN g % 5 = 0 THEN 30 WHEN g % 2 = 0 THEN -7 ELSE -6 END`); // a strong winner over a long week
    play(c, CAT, 40, '40'); // 800 big blinds in 40 hands
    scan(c);
    expect(
      Number(
        c.engine(
          `SELECT min(w) FROM (SELECT sum(CASE WHEN winner_id IN ('${ANN}','${BOB}','${CAT}') THEN amount ELSE -amount END)/2 w FROM public.ca_hand_transfers GROUP BY CASE WHEN winner_id IN ('${ANN}','${BOB}','${CAT}') THEN winner_id ELSE loser_id END) x;`
        )
      )
    ).toBeGreaterThan(300);
    expect(flags(c)).toEqual([]);
  });

  it('chips won from people, or outside the visit, are not counted', () => {
    const c = estate();
    play(c, ANN, 300, '6', { horse: BOB });
    play(c, ANN, 300, '6', { at: `now() - interval '6 days'` }); // before the Horse was borrowed
    play(c, CAT, 300, '6', { horse: HORSES[9] }); // a Horse this club never borrowed
    play(c, CAT, 300, '6', { where: OTHER_CLUB });
    scan(c);
    expect(flags(c)).toEqual([]);
  });

  it('the owner winning from his own bank, and the certificate, are left out', () => {
    const c = estate();
    play(c, OWNER, 300, '6');
    scan(c);
    expect(flags(c)).toEqual([]);
    const cert = estate('ca-customization-cert-postdeploy-standing-owner@example.invalid');
    play(cert, ANN, 300, '6');
    scan(cert);
    expect(flags(cert)).toEqual([]);
  });

  it('a decided flag does not come back with the same hands, and comes back if it goes on', () => {
    const c = estate();
    play(c, ANN, 300, '6');
    scan(c);
    const decide = (who: string) =>
      c.as(
        who,
        `public.fn_review_anti_cheat_flag('${CLUB}', (SELECT id FROM public.anti_cheat_flags LIMIT 1), 'dismissed', NULL)`
      );
    expect(decide(OWNER)).toMatchObject({ ok: true });
    scan(c);
    expect(flags(c)).toHaveLength(1);
    c.engine(`UPDATE public.anti_cheat_flags SET reviewed_at = now() - interval '8 days';`);
    scan(c);
    expect(flags(c)).toHaveLength(2);
  });

  it('trouble in this part never costs the scan its own answer', () => {
    const c = estate();
    c.engine(`ALTER TABLE public.anti_cheat_flags RENAME TO gone;`);
    expect(scan(c)).toMatchObject({ ok: true });
  });
});

it('nobody decides a flag about himself: another reviewer does', () => {
  const c = estate();
  play(c, CO_OWNER, 300, '6');
  scan(c);
  expect(flags(c)).toHaveLength(1);
  const call = `public.fn_review_anti_cheat_flag('${CLUB}', (SELECT id FROM public.anti_cheat_flags LIMIT 1), 'dismissed', NULL)`;
  expect(JSON.parse(c.engine(`${person(CO_OWNER)}SELECT ${call};`))).toEqual({
    ok: false,
    reason: 'your_own_flag',
    updated: 0,
  });
  expect(flags(c)[0]).toContain('|open|');
  expect(JSON.parse(c.engine(`${person(OWNER)}SELECT ${call};`))).toMatchObject({ ok: true });
});
