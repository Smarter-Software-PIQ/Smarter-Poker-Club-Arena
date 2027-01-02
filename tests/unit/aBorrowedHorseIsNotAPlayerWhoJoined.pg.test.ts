import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { withScratchPostgres } from '../helpers/clubDoorsPostgres';

/**
 * A BORROWED HORSE IS NOT A PLAYER WHO JOINED (2027-01-01), on real isolated PostgreSQL:
 * the four reads as they were installed, then the migration over them. Each case asks
 * the same question before and after, so it fails without the change, and a club that
 * never borrowed a Horse must get the same answer to the byte.
 */
const DIR = resolve(__dirname, '../../supabase/migrations');
const file = (version: string) =>
  readFileSync(resolve(DIR, readdirSync(DIR).find((name) => name.startsWith(version))!), 'utf8');
const MIGRATION = file('20270101212713');
const installed = (version: string, name: string) =>
  new RegExp(
    `CREATE (?:OR REPLACE )?FUNCTION ${name.replace('.', '\\.')}\\([\\s\\S]*?\\$function\\$;`
  ).exec(file(version))![0];

const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [OWNER, FRIEND, HORSE, SECOND_HORSE, HOUSE_HORSE] = [1, 2, 3, 4, 5].map(id);
const [CLUB, OTHER, TABLE] = [11, 12, 21].map(id);

interface Estate {
  sql: (text: string) => void;
  one: (text: string) => string;
  /** The same answer before and after the migration. */
  migrate: () => void;
}

/** CLUB has borrowed; OTHER never has, and holds a Horse that belongs to it. */
function estate(work: (db: Estate) => void) {
  withScratchPostgres('borrowed-horse-', ({ sql, one }) => {
    sql(`CREATE SCHEMA auth; CREATE SCHEMA smarter_private;
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
        $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      CREATE TABLE smarter_private.club_horse_visits(club_id uuid, horse_id uuid, status text);
      CREATE TABLE profiles(id uuid PRIMARY KEY, is_horse boolean, role text, status text DEFAULT 'active');
      CREATE TABLE ca_incident_recipients(user_id uuid, scope text, active boolean);
      CREATE TABLE unions(id uuid, owner_id uuid); CREATE TABLE union_clubs(club_id uuid, union_id uuid);
      CREATE TABLE clubs(id uuid PRIMARY KEY, name text, owner_id uuid, union_id uuid, is_union boolean, is_platform boolean,
        asset text DEFAULT 'chips', lifecycle_status text DEFAULT 'active', status text DEFAULT 'active', created_at timestamptz DEFAULT now(),
        opening_checklist_started_at timestamptz DEFAULT now(), chip_treasury numeric DEFAULT 0, promo_balance numeric DEFAULT 0,
        insurance_balance numeric DEFAULT 0, chip_pool numeric DEFAULT 0);
      CREATE TABLE club_members(club_id uuid, user_id uuid, role text DEFAULT 'player', status text DEFAULT 'active', is_bot boolean,
        chip_balance numeric DEFAULT 0, held_chips numeric DEFAULT 0, locked_chips numeric DEFAULT 0, promo_balance numeric DEFAULT 0, diamonds integer DEFAULT 0);
      CREATE TABLE member_record_daily_facts(club_id uuid, user_id uuid, played_on date, hands bigint);
      CREATE TABLE chip_transactions(club_id uuid, transaction_type text, from_user_id uuid, to_user_id uuid);
      CREATE TABLE player_stats(club_id uuid, hands_played int); CREATE TABLE rake_attributions(club_id uuid);
      CREATE TABLE tournaments(id uuid, club_id uuid, status text, started_at timestamptz);
      CREATE TABLE tournament_players(club_id uuid, tournament_id uuid);
      CREATE TABLE club_wallets(club_id uuid, chip_balance numeric, insurance_balance numeric);
      CREATE TABLE agents(club_id uuid, business_balance numeric, player_balance numeric, promo_balance numeric);
      CREATE TABLE tables(id uuid, club_id uuid);
      CREATE TABLE table_seats(table_id uuid, user_id uuid, stack numeric, left_at timestamptz);
      CREATE TABLE table_pending_addons(table_id uuid, user_id uuid, amount numeric, resolved_at timestamptz);
      CREATE TABLE bbj_pools(club_id uuid, union_id uuid, main_balance numeric, backup_balance numeric, promo_balance numeric);
      CREATE TABLE spin_bonus_pools(club_id uuid, balance numeric);
      CREATE TABLE cashout_requests(id uuid, club_id uuid, status text, completed_at timestamptz);
      CREATE TABLE chip_escrow(cashout_request_id uuid, player_id uuid, amount numeric, released_at timestamptz);
      CREATE TABLE chip_escrow_holds(club_id uuid, user_id uuid, amount numeric, status text);
      CREATE TABLE tournament_tickets(club_id uuid, holder_id uuid, value numeric, status text);
      CREATE TABLE tournament_escrow(tournament_id uuid, prize_balance numeric, bounty_balance numeric, fee_balance numeric);
      CREATE TABLE club_opening_setups(club_id uuid, leaderboard_seed_remaining numeric);
      CREATE TABLE cash_rake_pending(table_id uuid); CREATE TABLE hand_bank_obligation_pending(table_id uuid);
      CREATE TABLE hand_wallet_return_pending(club_id uuid);
      CREATE TABLE chip_ledger(club_id uuid, category text); CREATE TABLE club_diamond_wallets(club_id uuid, balance numeric);
      CREATE TABLE promo_vault_inventory(club_id uuid, quantity int); CREATE TABLE chip_requests(club_id uuid, status text);
      CREATE TABLE notification_preferences(user_id uuid, mute_all boolean, push_type_prefs jsonb);
      CREATE TABLE user_notification_preferences(user_id uuid, club_updates boolean);
      CREATE TABLE smarter_private.empty_club_nudges(club_id uuid);
      CREATE FUNCTION fn_notification_type_pref_key(text) RETURNS text LANGUAGE sql AS 'SELECT $1';
      CREATE FUNCTION fn_notification_pref_off(jsonb, timestamptz) RETURNS boolean LANGUAGE sql AS 'SELECT false';
      CREATE FUNCTION fn_union_week_start(timestamptz) RETURNS timestamptz LANGUAGE sql AS 'SELECT $1';
      CREATE FUNCTION smarter_private.club_rake_recorded(uuid, uuid, timestamptz, timestamptz) RETURNS boolean LANGUAGE sql AS 'SELECT false';
      CREATE FUNCTION smarter_private.ca_is_test_club(uuid) RETURNS boolean LANGUAGE sql AS 'SELECT false';
      ${installed('20270101163047', 'smarter_private.ca_caller_is_platform_owner')}
      ${installed('20270101163047', 'public.fn_ca_new_club_progress')}
      ${installed('20270101163513', 'public.fn_club_first_steps')}
      ${installed('20270101091458', 'public.fn_club_union_join_blockers')}
      ${[
        'abandoned_club_age',
        'abandoned_club_reason_at',
        'abandoned_club_closes_on',
        'empty_clubs_due',
      ]
        .map((name) => installed('20270101163046', `smarter_private.${name}`))
        .join('\n')}
      INSERT INTO profiles VALUES ('${OWNER}', false, 'god'), ('${FRIEND}', false, 'user'), ('${HORSE}', true, 'user'),
        ('${SECOND_HORSE}', true, 'user'), ('${HOUSE_HORSE}', true, 'user');
      INSERT INTO ca_incident_recipients VALUES ('${OWNER}', 'platform', true);
      INSERT INTO clubs(id, name, owner_id, created_at) VALUES ('${CLUB}', 'Alone With Horses', '${OWNER}', now() - interval '20 days'),
        ('${OTHER}', 'Its Own Horse', '${OWNER}', now() - interval '20 days');
      INSERT INTO club_members(club_id, user_id, role) VALUES ('${CLUB}', '${OWNER}', 'owner'), ('${OTHER}', '${OWNER}', 'owner');
      INSERT INTO club_members(club_id, user_id, chip_balance) VALUES ('${OTHER}', '${HOUSE_HORSE}', 75);
      INSERT INTO tables VALUES ('${TABLE}', '${CLUB}');
      -- One Horse at the table, one gone home; each dealt hands on the first day and in the second week.
      INSERT INTO smarter_private.club_horse_visits VALUES ('${CLUB}', '${HORSE}', 'closed'), ('${CLUB}', '${HORSE}', 'open'),
        ('${CLUB}', '${SECOND_HORSE}', 'closed');
      INSERT INTO club_members(club_id, user_id) VALUES ('${CLUB}', '${HORSE}');
      INSERT INTO club_members(club_id, user_id, status) VALUES ('${CLUB}', '${SECOND_HORSE}', 'suspended');
      INSERT INTO member_record_daily_facts SELECT c.id, u, (c.created_at AT TIME ZONE 'UTC')::date + d, 9
        FROM clubs c CROSS JOIN unnest(ARRAY[0, 8]) d
        CROSS JOIN LATERAL unnest(CASE WHEN c.id = '${CLUB}' THEN ARRAY['${OWNER}', '${HORSE}', '${SECOND_HORSE}']::uuid[]
          ELSE ARRAY['${HOUSE_HORSE}']::uuid[] END) u;`);
    const others = () =>
      one(`SET request.jwt.claim.sub = '${OWNER}'; SELECT jsonb_build_array(
        (SELECT c FROM jsonb_array_elements(fn_ca_new_club_progress() -> 'clubs') c WHERE c ->> 'id' = '${OTHER}'),
        fn_club_first_steps('${OTHER}'), fn_club_union_join_blockers('${OTHER}'),
        (SELECT count(*) FROM smarter_private.empty_clubs_due((SELECT created_at + interval '2 days' FROM clubs WHERE id = '${OTHER}'))
          WHERE club_id = '${OTHER}'))`);
    work({
      sql,
      one,
      migrate: () => {
        const before = others();
        expect(before).toContain('"invited": true');
        sql(MIGRATION);
        expect(others()).toBe(before);
      },
    });
  });
}

describe('a Horse the club bank lent', () => {
  it('did not join, and did not play the club its first game or its second week', () => {
    estate(({ sql, one, migrate }) => {
      const step = () =>
        one(`SET request.jwt.claim.sub = '${OWNER}';
          SELECT c ->> 'step' FROM jsonb_array_elements(fn_ca_new_club_progress() -> 'clubs') c WHERE c ->> 'id' = '${CLUB}'`)
          .split('\n')
          .at(-1);
      const counts = () =>
        one(`SET request.jwt.claim.sub = '${OWNER}';
          SELECT concat_ws(' ', w -> 'created', w -> 'joined', w -> 'played', w -> 'second_week')
            FROM jsonb_array_elements(fn_ca_new_club_progress() -> 'weeks') w`)
          .split('\n')
          .at(-1);
      expect([step(), counts()]).toEqual(['4', '2 2 2 2']);
      migrate();
      expect([step(), counts()]).toEqual(['1', '2 1 1 1']);
      // A person who comes is counted from that day, Horses or not.
      sql(`INSERT INTO club_members(club_id, user_id) VALUES ('${CLUB}', '${FRIEND}')`);
      expect(step()).toBe('2');
      sql(
        `INSERT INTO member_record_daily_facts SELECT id, '${FRIEND}', (created_at AT TIME ZONE 'UTC')::date + 1, 1 FROM clubs WHERE id = '${CLUB}'`
      );
      expect(step()).toBe('3');
    });
  });

  it('is not an invited player, and a game with Horses is still a first game', () => {
    estate(({ sql, one, migrate }) => {
      const steps = () => {
        const answer = JSON.parse(
          one(`SET request.jwt.claim.sub = '${OWNER}'; SELECT fn_club_first_steps('${CLUB}')`)
            .split('\n')
            .at(-1)!
        );
        return [answer.invited, answer.chipsSent, answer.gamePlayed];
      };
      sql(`INSERT INTO player_stats VALUES ('${CLUB}', 9)`);
      expect(steps()).toEqual([true, false, true]);
      migrate();
      expect(steps()).toEqual([false, false, true]);
      sql(`INSERT INTO club_members(club_id, user_id) VALUES ('${CLUB}', '${FRIEND}')`);
      expect(steps()).toEqual([true, false, true]);
    });
  });

  it('is named, with the chips it holds, before a club asks to join a union', () => {
    estate(({ sql, one, migrate }) => {
      const list = () => JSON.parse(one(`SELECT fn_club_union_join_blockers('${CLUB}')`));
      const HOME =
        'Turn Horses Off In Club Settings. They Finish Their Hand And Bring Them Back To The Club Bank.';
      sql(`INSERT INTO table_seats VALUES ('${TABLE}', '${HORSE}', 180.5, NULL), ('${TABLE}', '${HORSE}', 999, now());
        INSERT INTO table_pending_addons VALUES ('${TABLE}', '${HORSE}', 20, NULL);
        UPDATE club_members SET chip_balance = 1000 WHERE club_id = '${CLUB}' AND user_id = '${HORSE}';`);
      expect(list()).toMatchObject({ is_empty: true, total: 0, steps: [] });
      migrate();
      expect(list()).toMatchObject({
        is_empty: false,
        total: 1200.5,
        horses_out: 1200.5,
        horses_out_count: 1,
        steps: [`1,200.50 Chips Are Out With Your Horses. ${HOME}`],
      });
      // With nothing left it is still at the table, and the club is still not ready.
      sql(
        `DELETE FROM table_seats; DELETE FROM table_pending_addons; UPDATE club_members SET chip_balance = 0 WHERE user_id = '${HORSE}'`
      );
      expect(list()).toMatchObject({
        is_empty: false,
        total: 0,
        steps: [`Your Horses Are Still At The Tables. ${HOME}`],
      });
      // Gone home: nothing is said of Horses, and the club's own money is all that is left to say.
      sql(`UPDATE smarter_private.club_horse_visits SET status = 'closed'`);
      expect(list()).toMatchObject({ is_empty: true, steps: [] });
      expect(list()).not.toHaveProperty('horses_out');
      sql(`UPDATE clubs SET chip_treasury = 5 WHERE id = '${CLUB}'`);
      expect(list().steps).toEqual([expect.stringMatching(/^5\.00 Chips Are The Club's Own/)]);
      // A credit that came after it left is still out, and the club's money stays the last step.
      sql(`UPDATE club_members SET chip_balance = 3 WHERE user_id = '${SECOND_HORSE}'`);
      expect(list().steps).toEqual([
        `3.00 Chips Are Out With Your Horses. ${HOME}`,
        expect.stringMatching(/^5\.00 Chips Are The Club's Own/),
      ]);
      expect(
        one(
          `SELECT has_function_privilege('authenticated', 'fn_club_union_join_blockers(uuid)', 'EXECUTE')`
        )
      ).toBe('f');
    });
  });

  it('does not keep an owner nobody has joined from his one notice, which promises no closing', () => {
    estate(({ sql, one, migrate }) => {
      const due = () =>
        one(`SELECT count(*) FROM smarter_private.empty_clubs_due(
          (SELECT created_at + interval '2 days' FROM clubs WHERE id = '${CLUB}')) WHERE club_id = '${CLUB}'`);
      const closes = () =>
        one(`SELECT coalesce(smarter_private.abandoned_club_closes_on('${CLUB}')::text, 'none')`);
      // The bank's loan is in the journal, as the lending door writes it.
      sql(`INSERT INTO chip_ledger VALUES ('${CLUB}', 'horse_funding')`);
      expect([due(), closes()]).toEqual(['0', 'none']);
      migrate();
      expect([due(), closes()]).toEqual(['1', 'none']);
      // A person who joined, and one who left again, still ends it.
      sql(
        `INSERT INTO club_members(club_id, user_id, status) VALUES ('${CLUB}', '${FRIEND}', 'suspended')`
      );
      expect(due()).toBe('0');
    });
  });
});
