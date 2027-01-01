import { expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { withScratchPostgres } from '../helpers/clubDoorsPostgres';

/**
 * THE OWNER SEES WHERE NEW CLUBS STALL (2027-01-01), on real isolated PostgreSQL:
 * the count as shipped, over clubs at every step, and everybody it refuses.
 */
const DIR = resolve(__dirname, '../../supabase/migrations');
const file = (version: string) =>
  readFileSync(resolve(DIR, readdirSync(DIR).find((name) => name.startsWith(version))!), 'utf8');
const TEST_CLUB =
  /CREATE OR REPLACE FUNCTION smarter_private\.ca_is_test_club[\s\S]*?\$function\$;/;
const id = (n: number, kind = 1) => `${kind}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [OWNER, GOD, STAFF, UNION_OWNER, PLAYER] = [1, 2, 3, 4, 5].map((n) => id(n, 3));
const UNION = id(900);

it('counts each new club at the step it reached, for the platform owner only', () => {
  withScratchPostgres('new-clubs-', ({ sql, one }) => {
    sql(`CREATE SCHEMA smarter_private; CREATE SCHEMA auth;
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      GRANT USAGE ON SCHEMA public TO authenticated;
      CREATE TABLE public.profiles(id uuid, role text);
      CREATE TABLE public.ca_incident_recipients(user_id uuid, scope text, active boolean);
      CREATE TABLE public.unions(id uuid, owner_id uuid);
      CREATE TABLE public.clubs(id uuid, name text, description text, owner_id uuid, union_id uuid, is_union boolean,
        is_platform boolean, asset text DEFAULT 'chips', lifecycle_status text DEFAULT 'active', created_at timestamptz);
      CREATE TABLE public.club_members(club_id uuid, user_id uuid, status text);
      CREATE TABLE public.member_record_daily_facts(club_id uuid, user_id uuid, played_on date, hands bigint);
      CREATE FUNCTION public.fn_ca_is_fixture_account(u uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT u = '${id(66, 2)}' $$;
      ${TEST_CLUB.exec(file('20270101163046'))![0]}
      INSERT INTO public.profiles VALUES ('${OWNER}', 'admin'), ('${GOD}', 'god'), ('${STAFF}', 'admin');
      INSERT INTO public.ca_incident_recipients VALUES ('${OWNER}', 'platform', true), ('${STAFF}', 'platform', false);
      INSERT INTO public.unions VALUES ('${UNION}', '${UNION_OWNER}');`);
    /** A club opened at noon Chicago time on the Wednesday this many weeks ago. */
    let next = 0;
    const club = (weeks: number, name: string, more = '') => {
      const n = ++next;
      sql(`INSERT INTO clubs(id, name, owner_id, created_at) VALUES ('${id(n)}', '${name}', '${id(n, 2)}',
          (date_trunc('week', now() AT TIME ZONE 'America/Chicago') - interval '${weeks} weeks' + interval '2 days 12 hours')
            AT TIME ZONE 'America/Chicago');
        ${more.replaceAll('$CLUB', id(n)).replaceAll('$OWNER', id(n, 2))}`);
      return id(n);
    };
    const member = (who = PLAYER, status = 'active') =>
      `INSERT INTO club_members VALUES ('$CLUB', '${who}', '${status}');`;
    const hand = (day: number, who = PLAYER) =>
      `INSERT INTO member_record_daily_facts SELECT id, '${who}', (created_at AT TIME ZONE 'UTC')::date + ${day}, 4 FROM clubs WHERE id = '$CLUB';`;
    const inUnion = `UPDATE clubs SET union_id='${UNION}' WHERE id='$CLUB'; ${member(UNION_OWNER)}`;
    const closed = `UPDATE clubs SET lifecycle_status='retired' WHERE id='$CLUB';`;

    club(4, 'Nobody Came', closed);
    club(4, 'Asked And Never Let In', member(PLAYER, 'pending'));
    club(4, 'Owner Alone At A Table', hand(1).replace(PLAYER, '$OWNER'));
    club(4, 'Joined', member());
    club(4, 'Played Day 0 And 6', member() + hand(0) + hand(6));
    club(4, 'Played Day 14', member() + hand(0) + hand(14));
    club(4, 'Played Day 7', member() + hand(0) + hand(7));
    club(4, 'Played Day 13', member() + hand(13));
    club(4, 'Union Alone', inUnion);
    club(4, 'Union Played', inUnion + member() + hand(1));
    club(1, 'Young', member() + hand(0));
    club(1, 'Young And Closed', member() + hand(0) + closed);
    club(1, 'Young And Back', member() + hand(0) + hand(7));
    // None of these is a new club of a real owner, or is in the twelve weeks.
    club(4, 'Cert HU 20618487');
    club(4, 'The Union', `UPDATE clubs SET is_union=true WHERE id='$CLUB';`);
    club(4, 'Arena', `UPDATE clubs SET asset='diamonds' WHERE id='$CLUB';`);
    club(4, 'Fixture', `UPDATE clubs SET owner_id='${id(66, 2)}' WHERE id='$CLUB';`);
    club(13, 'Old');

    sql(file('20270101163047'));
    const ask = (who: string) =>
      JSON.parse(
        one(
          `SET ROLE authenticated; SET request.jwt.claim.sub = '${who}'; SELECT public.fn_ca_new_club_progress()`
        )
          .split('\n')
          .at(-1)!
      );
    for (const who of ['', STAFF, PLAYER, id(1, 2)])
      expect(ask(who), who).toEqual({ ok: false, reason: 'not_owner' });
    expect(ask(GOD).ok).toBe(true);

    const answer = ask(OWNER);
    const weeks = answer.weeks.map(({ week: _week, ...rest }: { week: string }) => rest);
    expect(weeks).toEqual([
      {
        kind: 'standalone',
        created: 3,
        joined: 3,
        played: 3,
        second_week: 1,
        second_week_waiting: 1,
      },
      {
        kind: 'standalone',
        created: 8,
        joined: 5,
        played: 4,
        second_week: 2,
        second_week_waiting: 0,
      },
      { kind: 'union', created: 2, joined: 1, played: 1, second_week: 0, second_week_waiting: 0 },
    ]);
    const steps = Object.fromEntries(
      answer.clubs.map((c: { name: string; step: number; waiting: boolean }) => [
        c.name,
        c.waiting ? `${c.step} waiting` : c.step,
      ])
    );
    expect(steps).toEqual({
      'Nobody Came': 1,
      'Asked And Never Let In': 1,
      'Owner Alone At A Table': 1,
      Joined: 2,
      'Played Day 0 And 6': 3,
      'Played Day 14': 3,
      'Played Day 7': 4,
      'Played Day 13': 4,
      'Union Alone': 1,
      'Union Played': 3,
      Young: '3 waiting',
      'Young And Closed': 3,
      'Young And Back': 4,
    });
    // A club opened on Sunday night in Chicago is that week's, though it is Monday in UTC.
    sql(`DELETE FROM clubs; INSERT INTO clubs(id, name, owner_id, created_at) VALUES ('${id(1)}', 'Sunday', '${id(1, 2)}',
      (date_trunc('week', now() AT TIME ZONE 'America/Chicago') - interval '2 weeks' - interval '1 hour') AT TIME ZONE 'America/Chicago')`);
    expect(ask(OWNER).weeks[0].week).toBe(
      one(
        `SELECT (date_trunc('week', now() AT TIME ZONE 'America/Chicago') - interval '3 weeks')::date`
      )
    );
    expect(
      one(
        `SELECT has_function_privilege('anon', 'public.fn_ca_new_club_progress(integer)', 'EXECUTE')`
      )
    ).toBe('f');
  });
}, 120_000);
