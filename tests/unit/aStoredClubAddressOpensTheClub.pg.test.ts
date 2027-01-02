import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { withScratchPostgres } from '../helpers/clubDoorsPostgres';

/**
 * A STORED CLUB ADDRESS OPENS THE CLUB (2027-01-01), on real isolated PostgreSQL: the installed
 * functions, then the migration over them. The bell and the phone both open what is stored, and the
 * push is queued by the installed function that copies it.
 */
const ROOT = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const INSTALLED = read('tests/unit/fixtures/notification-address-installed-20270101.sql');
const MIGRATION = read(
  'supabase/migrations/20270101231015_a_stored_club_address_opens_the_club.sql'
);
const MIRROR =
  /CREATE OR REPLACE FUNCTION public\.fn_mirror_notification_to_push_outbox\(\)[\s\S]*?\$function\$;/.exec(
    read('supabase/migrations/20260928032225_owner_accounting_alerts_carry_the_fleet_address.sql')
  )![0];
const id = (kind: number) => `${kind}0000000-0000-0000-0000-000000000001`;
const [CLUB, OWNER, PLAYER, ROOM] = [1, 2, 3, 4].map(id);
const RIGHT = `/hub/club-arena/clubs/${CLUB}`;

it('sends the bell and the phone to the club a notice names', () => {
  withScratchPostgres('club-address-', ({ sql, one }) => {
    sql(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE TABLE public.profiles(id uuid, username text, is_horse boolean);
      CREATE TABLE public.clubs(id uuid, owner_id uuid, name text);
      CREATE TABLE public.club_members(club_id uuid, user_id uuid, chip_balance numeric);
      CREATE TABLE public.tables(id uuid, tournament_id uuid);
      CREATE TABLE public.table_seats(table_id uuid, user_id uuid, club_id uuid, stack numeric, left_at timestamptz);
      CREATE TABLE public.ca_promo_only_policy(id boolean, promo_only_heater_alert_multiplier numeric);
      CREATE TABLE public.ca_promo_play_through_grants(club_id uuid, user_id uuid, amount numeric);
      CREATE TABLE public.accounting_invoice_deliveries(invoice_id uuid, recipient_id uuid, delivery_mode text,
        message_id uuid, notification_id uuid);
      CREATE TABLE public.settlement_invoices(id uuid, invoice_number text, net_amount numeric, invoice_type text);
      CREATE TABLE public.social_messages(id uuid, conversation_id uuid, message_type text, media_metadata jsonb);
      CREATE TABLE public.push_outbox(recipient_user_id uuid, title text, body text, url text, event text, tag text,
        status text, failure_reason text, related_entity_id uuid, accounting_notification_id uuid);
      CREATE TABLE public.notifications(id uuid DEFAULT gen_random_uuid(), user_id uuid, actor_id uuid, type text,
        title text, message text, link text, action_url text, data jsonb, metadata jsonb, created_at timestamptz DEFAULT now());
      CREATE FUNCTION public.fn_url_encode_segment(text) RETURNS text LANGUAGE sql AS $$ SELECT $1 $$;
      CREATE FUNCTION public.fn_notify_display_name(uuid) RETURNS text LANGUAGE sql AS $$ SELECT 'River Rat' $$;
      CREATE FUNCTION public.fn_ca_is_promo_only_player(uuid, uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
      ${INSTALLED}
      ${MIRROR}
      CREATE TRIGGER trg_notification_fill_action_url BEFORE INSERT ON public.notifications
        FOR EACH ROW EXECUTE FUNCTION public.fn_notification_fill_action_url();
      CREATE TRIGGER trg_mirror_notification_to_push_outbox AFTER INSERT ON public.notifications
        FOR EACH ROW EXECUTE FUNCTION public.fn_mirror_notification_to_push_outbox();
      INSERT INTO public.profiles VALUES ('${PLAYER}', 'riverrat', false);
      INSERT INTO public.clubs VALUES ('${CLUB}', '${OWNER}', 'Kings Club');
      INSERT INTO public.club_members VALUES ('${CLUB}', '${PLAYER}', 5000);
      INSERT INTO public.ca_promo_only_policy VALUES (true, 10);
      INSERT INTO public.ca_promo_play_through_grants VALUES ('${CLUB}', '${PLAYER}', 25);`);
    /** What a notice stores, and what its push opens. */
    const stored = (data: object, link: string | null = null, actionUrl: string | null = null) => {
      const text = (value: string | null) => (value === null ? 'NULL' : `'${value}'`);
      sql(`TRUNCATE public.notifications, public.push_outbox;
        INSERT INTO public.notifications(user_id, type, title, link, action_url, data)
        VALUES ('${PLAYER}', 'rakeback_received', 'T', ${text(link)}, ${text(actionUrl)}, '${JSON.stringify(data)}')`);
      const [bell, other, phone] = one(
        `SELECT n.link, n.action_url, p.url FROM public.notifications n JOIN public.push_outbox p ON p.related_entity_id = n.id`
      ).split('|');
      return { bell: bell || other, phone };
    };
    const heater = () => {
      sql(
        'TRUNCATE public.notifications, public.push_outbox; SELECT public.fn_ca_promo_only_heater_scan(5)'
      );
      return one('SELECT url FROM public.push_outbox');
    };

    expect(stored({ club_id: CLUB }, `/club/${CLUB}`).phone, 'before').toBe(`/club/${CLUB}`);
    expect(stored({ club_id: CLUB }).phone, 'before').toBe(`/club/${CLUB}`);
    expect(heater(), 'before').toBe(`/hub/club-arena/club/${CLUB}`);

    sql(MIGRATION);

    const right = { bell: RIGHT, phone: RIGHT };
    expect(stored({ club_id: CLUB }, `/club/${CLUB}`), 'the weekly rakeback writer').toEqual(right);
    expect(stored({ clubId: CLUB }, null, `/hub/club-arena/club/${CLUB}`)).toEqual(right);
    expect(stored({ club_id: CLUB }), 'a kind with no address of its own').toEqual(right);
    expect(heater()).toBe(RIGHT);

    // World Hub's page of a card room, and everything else, stays as written.
    const same = (url: string) => ({ bell: url, phone: url });
    expect(stored({ page_type: 'club', page_id: ROOM })).toEqual(same(`/club/${ROOM}`));
    for (const url of [`/club/${ROOM}`, `${RIGHT}/cashier`, '/hub/club-arena/rakeback'])
      expect(stored({ club_id: CLUB }, url), url).toEqual(same(url));
    expect(stored({}, `/club/${CLUB}`)).toEqual(same(`/club/${CLUB}`));
    expect(stored({}).phone).toBe('/hub');
  });
}, 60_000);
