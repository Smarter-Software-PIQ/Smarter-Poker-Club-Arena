import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { withScratchPostgres } from '../helpers/clubDoorsPostgres';

/**
 * A FORMER MEMBER READS NOTHING OF THE CLUB (2026-12-31), on real isolated
 * PostgreSQL: production's own policies, then the migration over them. One row
 * of every kind is written for one standalone club, and each person asks for it.
 */
const ROOT = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const INSTALLED = read('tests/unit/fixtures/club-policies-installed-20261231.sql');
const MIGRATION = read(
  'supabase/migrations/20270101041528_a_former_member_reads_nothing_of_the_club.sql'
);
/** Engine tables are changed by their own file, in the daily window. */
const WAITS_FOR_THE_WINDOW = [
  'anti_cheat_events',
  'bbj_contributions',
  'cash_games',
  'rake_records',
  'seven_deuce_bounties',
  'table_chat_mutes',
  'table_waitlist',
  'tournament_schedules',
  'union_clubs',
];
const id = (kind: number, n: number) => `${kind}0000000-0000-0000-0000-00000000000${n}`;
const [CLUB, TABLE, AGENT, UNION] = [id(1, 1), id(3, 1), id(6, 1), id(1, 3)];
const [OWNER, MEMBER, OUTSIDER, WAITING, LEFT] = [1, 2, 3, 4, 5].map((n) => id(2, n));

const WINDOW_MIGRATION = read(
  'supabase/migrations/20270101041532_somebody_elses_waiting_list_and_games_stay_private.sql'
);
const ALL_TABLES = [...INSTALLED.matchAll(/CREATE TABLE public\.(\w+)\(([^)]*)\)/g)].map(
  ([, name, columns]) => ({ name, columns })
);
const TABLES = ALL_TABLES.filter(({ name }) => !WAITS_FOR_THE_WINDOW.includes(name));
const ENGINE_TABLES = ALL_TABLES.filter(({ name }) => WAITS_FOR_THE_WINDOW.includes(name));

/** One row about the club, and about nobody who asks for it. */
const rowFor = ({ name, columns }: { name: string; columns: string }) => {
  const values: Record<string, string> = {
    club_id: CLUB,
    table_id: TABLE,
    agent_id: AGENT,
    union_id: UNION,
    status: name === 'table_waitlist' ? 'waiting' : 'published',
  };
  // A standalone club's games carry no union.
  if (name !== 'union_rakeback_log' && name !== 'union_clubs') delete values.union_id;
  const used = Object.keys(values).filter((column) => new RegExp(`(^|, )${column} `).test(columns));
  return `INSERT INTO public.${name}(${used.join(', ')}) VALUES (${used
    .map((column) => `'${values[column]}'`)
    .join(', ')});`;
};

it('answers a member, and nobody who left or is still waiting', () => {
  withScratchPostgres('club-policies-', ({ sql, one }) => {
    sql(`CREATE SCHEMA auth; CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      GRANT USAGE ON SCHEMA auth TO authenticated, anon;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
        $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
      CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT 'authenticated'::text $$;
      CREATE TABLE public.clubs(id uuid, union_id uuid, owner_id uuid, is_public boolean);
      CREATE TABLE public.unions(id uuid, owner_id uuid);
      CREATE TABLE public.union_admins(union_id uuid, user_id uuid);
      CREATE TABLE public.club_members(club_id uuid, user_id uuid, role text, status text);
      CREATE TABLE public.tables(id uuid, club_id uuid);
      CREATE TABLE public.agents(id uuid, club_id uuid, user_id uuid, status text);
      CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
      CREATE FUNCTION public.fn_is_platform_admin() RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
      CREATE FUNCTION public.fn_is_club_admin_uid(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
      CREATE FUNCTION public.ca_can_oversee_union(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
            CREATE FUNCTION public.fn_poker_can_read_games(c uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS
        $$ SELECT EXISTS (SELECT 1 FROM public.club_members WHERE club_id = c AND user_id = auth.uid()
             AND status IN ('active','approved')) $$;
      CREATE FUNCTION public.fn_ca_can_read_table_chat(t uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS
        $$ SELECT EXISTS (SELECT 1 FROM public.tables WHERE id = t AND public.fn_poker_can_read_games(club_id)) $$;
      CREATE FUNCTION public.fn_can_read_club_leaderboard(c uuid) RETURNS boolean LANGUAGE sql STABLE AS
        $$ SELECT public.fn_poker_can_read_games(c) $$;
      ${INSTALLED}
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
      INSERT INTO public.clubs VALUES ('${CLUB}', NULL, '${OWNER}', false);
      INSERT INTO public.union_clubs(union_id, club_id) VALUES ('${UNION}', '${CLUB}');
      INSERT INTO public.tables VALUES ('${TABLE}', '${CLUB}');
      INSERT INTO public.agents VALUES ('${AGENT}', '${CLUB}', NULL, 'active');
      INSERT INTO public.club_members VALUES ('${CLUB}', '${OWNER}', 'owner', 'active'),
        ('${CLUB}', '${MEMBER}', 'player', 'approved'), ('${CLUB}', '${WAITING}', 'player', 'pending'),
        ('${CLUB}', '${LEFT}', 'admin', 'suspended');
      ${ALL_TABLES.filter(({ name }) => name !== 'union_clubs')
        .map(rowFor)
        .join('\n')}`);
    /** The tables in which this person sees the club's row. */
    const readable = (who: string, tables = TABLES) => {
      const everyTable = tables
        .map(({ name }) => `CASE WHEN EXISTS (SELECT 1 FROM public.${name}) THEN '${name}' END`)
        .join(', ');
      return one(
        `SELECT set_config('test.uid', '${who}', false); SET ROLE authenticated; SELECT concat_ws(',', ${everyTable})`
      )
        .split('\n')
        .slice(2)
        .join('')
        .split(',')
        .filter(Boolean);
    };
    const files = (who: string, insert: string) => {
      try {
        one(
          `SELECT set_config('test.uid', '${who}', false); SET ROLE authenticated; INSERT INTO public.${insert}`
        );
        return true;
      } catch {
        return false;
      }
    };
    const request = (who: string, approver = OWNER) =>
      files(
        who,
        `credit_requests(requester_id, approver_id, club_id) VALUES ('${who}', '${approver}', '${CLUB}')`
      );
    const applies = (who: string) =>
      files(who, `union_applications(club_id, applicant_user_id) VALUES ('${CLUB}', '${who}')`);

    const ownersView = readable(OWNER);
    const membersView = readable(MEMBER);
    expect(readable(LEFT), 'somebody removed from staff read all of it').toEqual(
      expect.arrayContaining(['club_financial_summary', 'settlement_periods', 'table_templates'])
    );
    expect(readable(WAITING)).toContain('club_diamond_wallets');
    expect(readable(OUTSIDER)).toEqual(
      expect.arrayContaining(['promotions', 'leaderboard_reward_program_versions'])
    );
    expect([request(OUTSIDER), applies(OUTSIDER)]).toEqual([true, true]);
    sql(`DELETE FROM public.credit_requests WHERE requester_id IS NOT NULL;
      DELETE FROM public.union_applications WHERE applicant_user_id IS NOT NULL;`);

    sql(MIGRATION);

    for (const who of [OUTSIDER, WAITING, LEFT]) expect(readable(who), who).toEqual([]);
    expect(readable(OWNER)).toEqual(ownersView);
    expect(readable(MEMBER)).toEqual(membersView);
    expect([OUTSIDER, WAITING, LEFT].map((who) => request(who))).toEqual([false, false, false]);
    expect([request(MEMBER), request(MEMBER, OUTSIDER)]).toEqual([true, false]);
    expect([applies(OUTSIDER), applies(MEMBER), applies(OWNER)]).toEqual([false, false, true]);

    // The engine's tables, in their own file.
    const ownersGames = readable(OWNER, ENGINE_TABLES);
    const membersGames = readable(MEMBER, ENGINE_TABLES);
    expect(ownersGames).toEqual(ENGINE_TABLES.map(({ name }) => name));
    expect(readable(OUTSIDER, ENGINE_TABLES)).toEqual([
      'cash_games',
      'table_waitlist',
      'tournament_schedules',
    ]);
    expect(readable(LEFT, ENGINE_TABLES)).toContain('rake_records');
    sql(WINDOW_MIGRATION);
    for (const who of [OUTSIDER, WAITING, LEFT])
      expect(readable(who, ENGINE_TABLES), who).toEqual([]);
    expect(readable(OWNER, ENGINE_TABLES)).toEqual(ownersGames);
    expect(readable(MEMBER, ENGINE_TABLES)).toEqual(membersGames);
  });
}, 120_000);
