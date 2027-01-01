import { expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { withScratchPostgres } from '../helpers/clubDoorsPostgres';
import { postgresBin } from '../helpers/postgresBin';

/**
 * AN OWNER WHOSE CLUB IS STILL EMPTY IS TOLD ONCE (2027-01-01), on real isolated
 * PostgreSQL: the migration as shipped over the installed invite link, delivery
 * guard, type switches and test-account marker.
 */
const DIR = resolve(__dirname, '../../supabase/migrations');
const FILES = readdirSync(DIR);
const file = (version: string) =>
  readFileSync(resolve(DIR, FILES.find((name) => name.startsWith(version))!), 'utf8');
/** One installed function, as its newest migration wrote it. */
const body = (version: string, name: string) => {
  const sql = file(version);
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION ${name}(`);
  const head = sql.slice(start);
  const tag = /\bAS (\$\w*\$)/.exec(head)![1];
  return head.slice(0, head.indexOf(tag, head.indexOf(tag) + tag.length) + tag.length) + ';';
};
const id = (n: number, kind = 1) => `${kind}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const owner = (n: number) => id(n, 2);
// Noon, and three in the morning, on January 2 in Chicago.
const NOON = '2027-01-02 18:00:00+00';
const at = (time: string) => `'${time}'::timestamptz`;

it('writes to the owner of an empty club once, a day after it opens', () => {
  withScratchPostgres('empty-club-', ({ sql, one }) => {
    sql(`CREATE SCHEMA smarter_private; CREATE SCHEMA auth; CREATE SCHEMA extensions;
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
          (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid $$;
      CREATE TABLE auth.users(id uuid PRIMARY KEY, email text);
      CREATE TABLE public.ca_cert_accounts(user_id uuid, active boolean);
      CREATE TABLE public.profiles(id uuid PRIMARY KEY, player_number text, status text DEFAULT 'active', is_horse boolean DEFAULT false);
      CREATE TABLE public.unions(id uuid, owner_id uuid);
      CREATE TABLE public.clubs(id uuid PRIMARY KEY, club_id integer, name text, slug text, description text, owner_id uuid,
        union_id uuid, is_union boolean DEFAULT false, is_platform boolean DEFAULT false, asset text DEFAULT 'chips',
        status text DEFAULT 'active', lifecycle_status text DEFAULT 'active', created_at timestamptz);
      CREATE TABLE public.club_members(club_id uuid, user_id uuid, role text, status text,
        membership_lifecycle_status text DEFAULT 'active', PRIMARY KEY (club_id, user_id));
      CREATE TABLE public.club_invite_links(code text PRIMARY KEY, club_id uuid, inviter_id uuid, inviter_device_id text,
        UNIQUE (club_id, inviter_id));
      CREATE TABLE public.notification_preferences(user_id uuid, mute_all boolean, push_type_prefs jsonb);
      CREATE TABLE public.user_notification_preferences(user_id uuid, club_updates boolean);
      CREATE TABLE public.tournaments(id uuid, club_id uuid, union_id uuid);
      CREATE TABLE public.tables(id uuid, club_id uuid, union_id uuid);
      CREATE TABLE public.tournament_players(tournament_id uuid, user_id uuid, status text);
      CREATE TABLE public.table_seats(table_id uuid, user_id uuid, left_at timestamptz);
      CREATE TABLE public.club_join_deliveries(notification_id uuid, recipient_user_id uuid, member_user_id uuid,
        club_id uuid, admission_id uuid, state text);
      CREATE TABLE public.push_outbox(recipient_user_id uuid, title text, body text, url text, event text, tag text,
        status text, related_entity_id uuid);
      CREATE TABLE public.notifications(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, actor_id uuid, type text,
        title text, message text, link text, action_url text, data jsonb, metadata jsonb, read boolean DEFAULT false,
        is_read boolean DEFAULT false, created_at timestamptz DEFAULT now());
      ALTER TABLE public.club_members ADD diamonds integer DEFAULT 0;
      CREATE TABLE public.union_clubs(union_id uuid, club_id uuid);
      CREATE TABLE public.ca_incident_recipients(user_id uuid, scope text, active boolean);
      CREATE TABLE public.chip_ledger(club_id uuid, category text);
      CREATE TABLE public.club_diamond_wallets(club_id uuid, balance numeric);
      CREATE TABLE public.promo_vault_inventory(club_id uuid, quantity integer);
      CREATE TABLE public.tournament_tickets(club_id uuid, status text);
      CREATE TABLE public.chip_requests(club_id uuid, status text);
      CREATE TABLE public.cashout_requests(club_id uuid, status text, completed_at timestamptz);
      CREATE FUNCTION public.fn_notice_alert_allowed(uuid, uuid, uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
      CREATE FUNCTION public.fn_is_platform_operational_alert(text, text, jsonb) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
      CREATE FUNCTION public.fn_is_platform_alert_recipient(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
      CREATE FUNCTION public.fn_union_overseer_of_record(uuid, uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
      CREATE FUNCTION public.fn_club_scope_ids(p uuid) RETURNS uuid[] LANGUAGE sql AS $$ SELECT ARRAY[p] $$;
      CREATE FUNCTION public.fn_club_share_figures(uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT NULL::jsonb $$;
      ${body('20260908024742', 'public.fn_ca_is_fixture_account')}
      ${body('20261211142826', 'smarter_private.notification_producer_id')}
      ${body('20261015181214', 'public.fn_club_invite_join_path')}
      ${body('20261117195710', 'public.fn_club_invite_link')}
      ${body('20261218051241', 'public.fn_notification_pref_off')}
      ${body('20270101040852', 'public.fn_notification_type_pref_key')}
      ${body('20261218051241', 'public.fn_notification_row_pref_key')}
      ${body('20261218140843', 'public.fn_notification_type_turned_off_silences')}
      ${body('20261231085204', 'smarter_private.abandoned_club_reason')}
      ${body('20261231175831', 'smarter_private.close_abandoned_clubs_tick')}
      ${body('20270101041530', 'smarter_private.notification_audience')}
      ${body('20270101041530', 'smarter_private.club_notice_may_reach')}
      ${body('20270101041530', 'public.fn_notification_delivery_guard')}
      CREATE TRIGGER aa_notification_delivery_guard BEFORE INSERT ON public.notifications
        FOR EACH ROW EXECUTE FUNCTION public.fn_notification_delivery_guard();
      CREATE TRIGGER ab_notification_type_turned_off BEFORE INSERT ON public.notifications
        FOR EACH ROW EXECUTE FUNCTION public.fn_notification_type_turned_off_silences();`);

    let next = 0;
    /** A club opened this long before noon on January 2, with its owner in it. */
    const club = (age: string, name = 'River Rats', more = '') => {
      const n = ++next;
      sql(`INSERT INTO auth.users VALUES ('${owner(n)}', 'owner${n}@example.com');
        INSERT INTO public.profiles(id, player_number) VALUES ('${owner(n)}', '${n}');
        INSERT INTO public.clubs(id, name, owner_id, created_at)
          VALUES ('${id(n)}', '${name}', '${owner(n)}', ${at(NOON)} - interval '${age}');
        INSERT INTO public.club_members(club_id, user_id, role, status) VALUES ('${id(n)}', '${owner(n)}', 'owner', 'active');
        ${more.replaceAll('$CLUB', id(n)).replaceAll('$OWNER', owner(n))}`);
      return n;
    };
    const tick = (time = NOON) =>
      JSON.parse(one(`SELECT smarter_private.empty_club_nudge_tick(${at(time)})`));
    const told = () =>
      one('SELECT string_agg(user_id::text, $$,$$ ORDER BY user_id) FROM notifications');
    const receipts = () =>
      one(
        'SELECT string_agg(owner_id::text, $$,$$ ORDER BY owner_id) FROM smarter_private.empty_club_nudges'
      );

    const waiting = club('25 hours');
    const generated = club('2 days', 'Poker Club 41aabfec');
    const left = (status: string, lifecycle = 'active') =>
      `INSERT INTO club_members VALUES ('$CLUB', '${owner(900)}', 'player', '${status}', '${lifecycle}');`;
    const never = {
      'less than a day old': club('23 hours 59 minutes'),
      'older than seven days at the first run': club('7 days'),
      'somebody joined at 23 hours': club('25 hours', 'Joined', left('active')),
      'somebody is waiting to be let in': club('25 hours', 'Waiting', left('pending')),
      'somebody joined and left': club('25 hours', 'Left', left('suspended', 'departed')),
      retired: club(
        '2 days',
        'Closed',
        `UPDATE clubs SET lifecycle_status='retired' WHERE id='$CLUB';`
      ),
      suspended: club(
        '2 days',
        'Suspended',
        `UPDATE clubs SET status='suspended' WHERE id='$CLUB';`
      ),
      'a union': club('2 days', 'Union', `UPDATE clubs SET is_union=true WHERE id='$CLUB';`),
      'the platform club': club(
        '2 days',
        'House',
        `UPDATE clubs SET is_platform=true WHERE id='$CLUB';`
      ),
      'a certification account': club(
        '2 days',
        'Anything',
        `INSERT INTO ca_cert_accounts VALUES ('$OWNER', true);`
      ),
      'a disposable address': club(
        '2 days',
        'Anything',
        `UPDATE auth.users SET email='club-create-cert-1@smarter-poker.invalid' WHERE id='$OWNER';`
      ),
      'a certificate whose account lost its mark': club('2 days', 'Cert RH 03956131'),
      'a template certificate': club('2 days', 'Crest Cert Template c4059717'),
      'a renamed certificate': club(
        '2 days',
        'Renamed',
        `UPDATE clubs SET description='Closing certification club (reserved certification accounts only)' WHERE id='$CLUB';`
      ),
      'a Horse': club('2 days', 'Stable', `UPDATE profiles SET is_horse=true WHERE id='$OWNER';`),
      'a closed account': club(
        '2 days',
        'Gone',
        `UPDATE profiles SET status='deleted' WHERE id='$OWNER';`
      ),
      'club notices off': club(
        '2 days',
        'Quiet',
        `INSERT INTO notification_preferences VALUES ('$OWNER', false, '{"club_announcement": false}');`
      ),
      'club notices snoozed': club(
        '2 days',
        'Snoozed',
        `INSERT INTO notification_preferences VALUES ('$OWNER', false, '{"club_announcement": "2027-01-09T00:00:00Z"}');`
      ),
      'everything muted': club(
        '2 days',
        'Muted',
        `INSERT INTO notification_preferences VALUES ('$OWNER', true, '{}');`
      ),
      'club updates off': club(
        '2 days',
        'Older Switch',
        `INSERT INTO user_notification_preferences VALUES ('$OWNER', false);`
      ),
    };
    // The union's owner is put in every club of his union; he did not join it.
    const inUnion = club(
      '2 days',
      'In A Union',
      `INSERT INTO unions VALUES ('${id(800)}', '${owner(800)}'); UPDATE clubs SET union_id='${id(800)}' WHERE id='$CLUB';
       INSERT INTO club_members VALUES ('$CLUB', '${owner(800)}', 'player', 'active');`
    );
    const phoneOff = club(
      '2 days',
      'Bell Only',
      `INSERT INTO notification_preferences VALUES ('$OWNER', false, '{"phone:club_announcement": false}');`
    );
    const due = [waiting, generated, inUnion, phoneOff].map(owner).join(',');

    // The install runs the whole thing at noon and unwinds it: nobody is told.
    sql(file('20270101163044'));
    sql(file('20270101163046'));
    expect(one('SELECT count(*) FROM notifications')).toBe('0');
    expect(one('SELECT count(*) FROM club_invite_links')).toBe('0');

    // 9:59 AM and 8:00 PM in Chicago, in winter and in summer.
    for (const quiet of [
      '2027-01-02 15:59:00+00',
      '2027-01-03 02:00:00+00',
      '2027-07-02 14:59:00+00',
      '2027-07-03 01:00:00+00',
    ])
      expect(tick(quiet), quiet).toEqual({ sent: 0, reason: 'quiet_hours' });
    for (const open of ['2027-07-02 15:00:00+00', '2027-07-03 00:59:00+00'])
      expect(tick(open), open).toEqual({ sent: 0, refused: [] });
    expect(told()).toBe('');

    // One bad club never holds up the others, and leaves no receipt of its own.
    sql(`DELETE FROM club_members WHERE club_id='${id(waiting)}'`);
    const first = tick();
    expect(first.sent).toBe(3);
    expect(first.refused).toMatchObject([{ club_id: id(waiting) }]);
    expect(receipts()).toBe([generated, inUnion, phoneOff].map(owner).join(','));
    // With nobody else left to write to, the run fails where the cron check sees it.
    expect(() => tick()).toThrow(/empty club nudge refused/);
    sql(
      `INSERT INTO club_members VALUES ('${id(waiting)}', '${owner(waiting)}', 'owner', 'active')`
    );

    // Two ticks at once: the second finds the first one's row and writes nothing.
    sql(`BEGIN;
      SELECT smarter_private.empty_club_nudge_tick(${at(NOON)}) ->> 'sent' = '1' AS only_one \\gset
      \\if :only_one
      \\else
        SELECT 1/0;
      \\endif
      \\! ${postgresBin()}/psql -X -At -c "CREATE TABLE public.second AS SELECT smarter_private.empty_club_nudge_tick(${at(NOON)}) AS answer" >/dev/null 2>&1 &
      DO $$ BEGIN
        FOR i IN 1..100 LOOP
          PERFORM pg_sleep(0.1);
          PERFORM pg_stat_clear_snapshot();
          IF EXISTS (SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock') THEN RETURN; END IF;
        END LOOP;
        RAISE EXCEPTION 'the second tick never met the first';
      END $$;
      COMMIT;
      DO $$ BEGIN
        FOR i IN 1..100 LOOP
          IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'second') THEN RETURN; END IF;
          PERFORM pg_sleep(0.1);
        END LOOP;
        RAISE EXCEPTION 'the second tick never ended';
      END $$;`);
    expect(JSON.parse(one('SELECT answer FROM public.second'))).toEqual({ sent: 0, refused: [] });

    expect(told()).toBe(due);
    expect(receipts()).toBe(due);
    for (const [why, n] of Object.entries(never)) expect(told(), why).not.toContain(owner(n));

    const notice = (n: number) =>
      JSON.parse(one(`SELECT to_jsonb(n) FROM notifications n WHERE user_id='${owner(n)}'`));
    const code = (n: number) =>
      one(`SELECT code FROM club_invite_links WHERE inviter_id='${owner(n)}'`);
    expect(notice(waiting)).toMatchObject({
      type: 'club_empty_nudge',
      title: 'Nobody Has Joined Your Club Yet',
      message: `A Club Nobody Joins Closes On Friday, January 8. Text This Link To Your Players So They Can Join River Rats: https://smarter.poker/i/${code(waiting)}`,
      link: `/hub/club-arena/clubs/${id(waiting)}?invite=1`,
      read: false,
    });
    // It comes of age three minutes after the last run on Thursday.
    expect(notice(generated)).toMatchObject({
      message: `A Club Nobody Joins Closes On Friday, January 8. Name Your Club First, In Club Settings. Then Text This Link To Your Players So They Can Join: https://smarter.poker/i/${code(generated)}`,
      link: `/hub/club-arena/clubs/${id(generated)}/settings`,
    });
    for (const n of [waiting, generated]) expect(notice(n).message.length).toBeLessThan(178);
    // A club in a union never closes this way, so its owner is not told that it will.
    expect(notice(inUnion).message).toMatch(/^Text This Link/);
    expect(notice(phoneOff).data._push).toBe('phone_off');

    // The day is the closing rule's own: in force at that moment, and not a second before.
    const closes = (n: number) =>
      one(`SELECT smarter_private.abandoned_club_closes_on('${id(n)}')`);
    const abandoned = (n: number, more: string) =>
      one(`SELECT smarter_private.abandoned_club_reason_at(id, created_at
        + smarter_private.abandoned_club_age() ${more}) FROM clubs WHERE id = '${id(n)}'`);
    expect(abandoned(generated, '')).toBe('Closed Automatically: Nobody Joined Within 7 Days');
    expect(abandoned(generated, "- interval '1 second'")).toBe('');
    // The last run of a morning is at 17:57 UTC; a club that comes of age later waits a day.
    const opened = (time: string) => {
      sql(`UPDATE clubs SET created_at = ${at(time)} WHERE id = '${id(generated)}'`);
      return closes(generated);
    };
    expect(opened('2026-12-31 06:01:59+00')).toBe('2027-01-07');
    expect(opened('2026-12-31 17:57:00+00')).toBe('2027-01-07');
    expect(opened('2026-12-31 17:57:01+00')).toBe('2027-01-08');
    // 11 PM in Chicago on the 31st is already the 1st in UTC; it closes on the 8th.
    expect(opened('2027-01-01 05:00:00+00')).toBe('2027-01-08');
    // Nothing that saves a club, or that the closing door refuses, is promised a closing.
    const club7 = id(generated);
    for (const saved of [
      `UPDATE clubs SET union_id = '${id(800)}' WHERE id = '${club7}'`,
      `INSERT INTO union_clubs VALUES ('${id(800)}', '${club7}')`,
      `INSERT INTO ca_incident_recipients VALUES ('${owner(generated)}', 'platform', true)`,
      `INSERT INTO club_diamond_wallets VALUES ('${club7}', 5)`,
      `UPDATE club_members SET diamonds = 5 WHERE club_id = '${club7}'`,
      `INSERT INTO promo_vault_inventory VALUES ('${club7}', 1)`,
      `INSERT INTO tournament_tickets VALUES ('${club7}', 'issued')`,
      `INSERT INTO chip_requests VALUES ('${club7}', 'pending')`,
      `INSERT INTO cashout_requests VALUES ('${club7}', 'pending', NULL)`,
    ])
      expect(
        one(
          `BEGIN; ${saved}; SELECT 'day:' || COALESCE(smarter_private.abandoned_club_closes_on('${club7}')::text, 'none'); ROLLBACK`
        ),
        saved
      ).toContain('day:none');
    expect(closes(generated)).toBe('2027-01-08');

    // Never again, whatever becomes of the notice, the owner or the switch.
    sql(`DELETE FROM notifications; UPDATE clubs SET owner_id='${owner(900)}' WHERE id='${id(waiting)}';
      INSERT INTO profiles(id) VALUES ('${owner(900)}');`);
    expect(tick('2027-01-03 18:00:00+00').refused).toEqual([]);
    expect(
      one(`SELECT count(*) FROM notifications WHERE data->>'club_id' = '${id(waiting)}'`)
    ).toBe('0');
    // Two days on, the young club has had its one; the owners who said no have none.
    expect(told()).toBe(owner(never['less than a day old']));
    expect(
      one(`SELECT has_function_privilege('authenticated',
      'smarter_private.empty_club_nudge_tick(timestamptz)', 'EXECUTE')`)
    ).toBe('f');
  });
}, 120_000);
