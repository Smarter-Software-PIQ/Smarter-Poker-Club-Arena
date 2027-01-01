import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { withScratchPostgres } from '../helpers/clubDoorsPostgres';

/**
 * A CLUB NOTIFICATION STAYS INSIDE ITS CLUB (2026-12-31), on real isolated
 * PostgreSQL: the installed delivery guard, then the migration over it. Whoever
 * writes a notice, it reaches only people in the club or the game it names.
 */
const ROOT = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const INSTALLED = read('tests/unit/fixtures/notification-guard-installed-20261231.sql');
const MIGRATION = read(
  'supabase/migrations/20270101041530_a_club_notification_stays_inside_its_club.sql'
);
const id = (kind: number, n: number) => `${kind}0000000-0000-0000-0000-00000000000${n}`;
const [CLUB, UNION, IN_UNION, ALSO_IN_UNION, ARENA] = [1, 2, 3, 4, 5].map((n) => id(1, n));
const [OWNER, MEMBER, OUTSIDER, WAITING, LEFT, UNION_PLAYER, UNION_OWNER] = [
  1, 2, 3, 4, 5, 6, 7,
].map((n) => id(2, n));
const [TABLE, EVENT, UNION_EVENT, ARENA_EVENT] = [id(3, 1), id(5, 1), id(5, 2), id(5, 3)];

it('brings nobody to a club or a game he is not in', () => {
  withScratchPostgres('club-notices-', ({ sql, one }) => {
    sql(`CREATE SCHEMA smarter_private;
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE TABLE public.clubs(id uuid, owner_id uuid, union_id uuid, is_union boolean, asset text);
      CREATE TABLE public.club_members(club_id uuid, user_id uuid, status text, membership_lifecycle_status text);
      CREATE TABLE public.tournaments(id uuid, club_id uuid, union_id uuid);
      CREATE TABLE public.tables(id uuid, club_id uuid, union_id uuid);
      CREATE TABLE public.tournament_players(tournament_id uuid, user_id uuid, status text);
      CREATE TABLE public.table_seats(table_id uuid, user_id uuid, left_at timestamptz);
      CREATE TABLE public.club_join_deliveries(notification_id uuid, recipient_user_id uuid, member_user_id uuid,
        club_id uuid, admission_id uuid, state text);
      CREATE TABLE public.push_outbox(recipient_user_id uuid, title text, body text, url text, event text, tag text,
        status text, related_entity_id uuid);
      CREATE TABLE public.notifications(id uuid DEFAULT gen_random_uuid(), user_id uuid, actor_id uuid, type text,
        title text, message text, link text, action_url text, data jsonb, metadata jsonb, created_at timestamptz);
      CREATE FUNCTION public.fn_notice_alert_allowed(uuid, uuid, uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
      CREATE FUNCTION public.fn_ca_is_fixture_account(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
      CREATE FUNCTION public.fn_is_platform_operational_alert(text, text, jsonb) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
      CREATE FUNCTION public.fn_is_platform_alert_recipient(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
      CREATE FUNCTION public.fn_union_overseer_of_record(u uuid, who uuid) RETURNS boolean LANGUAGE sql AS
        $$ SELECT u = '${UNION}' AND who = '${UNION_OWNER}' $$;
      CREATE FUNCTION public.fn_club_scope_ids(p uuid) RETURNS uuid[] LANGUAGE sql STABLE AS
        $$ SELECT CASE WHEN (SELECT is_union FROM public.clubs WHERE id = p)
             THEN ARRAY(SELECT p UNION SELECT id FROM public.clubs WHERE union_id = p) ELSE ARRAY[p] END $$;
      ${INSTALLED}
      CREATE TRIGGER aa_notification_delivery_guard BEFORE INSERT ON public.notifications
        FOR EACH ROW EXECUTE FUNCTION public.fn_notification_delivery_guard();
      INSERT INTO public.clubs VALUES ('${CLUB}', '${OWNER}', NULL, false, 'chips'),
        ('${UNION}', NULL, '${UNION}', true, 'chips'), ('${IN_UNION}', NULL, '${UNION}', false, 'chips'),
        ('${ALSO_IN_UNION}', NULL, '${UNION}', false, 'chips'), ('${ARENA}', NULL, NULL, false, 'diamonds');
      INSERT INTO public.club_members VALUES ('${CLUB}', '${MEMBER}', 'approved', 'active'),
        ('${CLUB}', '${WAITING}', 'pending', 'active'), ('${CLUB}', '${LEFT}', 'suspended', 'departed'),
        ('${IN_UNION}', '${UNION_PLAYER}', 'active', 'active');
      INSERT INTO public.tournaments VALUES ('${EVENT}', '${CLUB}', NULL), ('${UNION_EVENT}', '${UNION}', '${UNION}'),
        ('${ARENA_EVENT}', '${ARENA}', NULL);
      INSERT INTO public.tables VALUES ('${TABLE}', '${CLUB}', NULL);`);
    /** Whether this notice reached the player's inbox. */
    const reaches = (who: string, type: string, data: object, column = 'data') => {
      sql(`TRUNCATE public.notifications; INSERT INTO public.notifications(user_id, type, title, ${column})
        VALUES ('${who}', '${type}', 'T', '${JSON.stringify(data)}')`);
      return one('SELECT count(*) FROM public.notifications') === '1';
    };
    const gameNotices: [string, object, string?][] = [
      ['table_invite', { tournament_id: EVENT }],
      ['table_invite', { tableId: TABLE }],
      ['tournament_starting', { tournamentId: EVENT, club_id: IN_UNION }],
      ['tournament_favorite_3m', { tournament_id: EVENT }],
      ['waitlist_seat_open', { table_id: TABLE }, 'metadata'],
      ['venue_alert', { club_id: CLUB }],
      ['club_announcement', { clubId: CLUB }],
      ['a_kind_nobody_has_named', { club_id: CLUB }],
    ];
    expect(reaches(OUTSIDER, 'table_invite', { tournament_id: EVENT }), 'before').toBe(true);

    sql(MIGRATION);

    for (const [type, data, column] of gameNotices) {
      for (const who of [OUTSIDER, WAITING, LEFT, UNION_PLAYER])
        expect(reaches(who, type, data, column), `${type} to ${who}`).toBe(false);
      for (const who of [MEMBER, OWNER]) expect(reaches(who, type, data, column), type).toBe(true);
    }
    // A union is one floor, whichever of its clubs the notice opens.
    for (const data of [{ tournament_id: UNION_EVENT }, { club_id: ALSO_IN_UNION }]) {
      expect(reaches(UNION_PLAYER, 'tournament_starting', data)).toBe(true);
      expect(reaches(UNION_OWNER, 'tournament_starting', data)).toBe(true);
      expect(reaches(MEMBER, 'tournament_starting', data)).toBe(false);
    }
    // The Diamond Arena is open to every player.
    expect(reaches(OUTSIDER, 'table_invite', { tournament_id: ARENA_EVENT })).toBe(true);
    // An invitation to join, and a player's own money and role, follow the player.
    for (const type of ['club_invite', 'cashout_approved', 'club_role_changed', 'tournament_cash'])
      expect(reaches(LEFT, type, { club_id: CLUB, tournament_id: EVENT }), type).toBe(true);
    // Somebody already in the game is told about it.
    sql(`INSERT INTO public.tournament_players VALUES ('${EVENT}', '${LEFT}', 'playing');
      INSERT INTO public.table_seats VALUES ('${TABLE}', '${WAITING}', NULL)`);
    expect(reaches(LEFT, 'tournament_resumed', { tournament_id: EVENT })).toBe(true);
    expect(reaches(WAITING, 'seat_open', { table_id: TABLE })).toBe(true);
    // Notices of other things, and ids that are not ours, are not judged.
    expect(reaches(OUTSIDER, 'like', {})).toBe(true);
    expect(reaches(OUTSIDER, 'venue_alert', { tournament_id: '1234', club_id: 'not-an-id' })).toBe(
      true
    );
    expect(reaches(OUTSIDER, 'venue_alert', { tournament_id: id(9, 9) })).toBe(true);
  });
}, 120_000);
