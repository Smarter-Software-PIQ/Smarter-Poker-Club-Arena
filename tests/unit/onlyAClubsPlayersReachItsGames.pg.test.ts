import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { withScratchPostgres } from '../helpers/clubDoorsPostgres';

/**
 * ONLY A CLUB'S PLAYERS REACH ITS GAMES (2026-12-31), on real isolated
 * PostgreSQL: the doors as production had them, then the migration as shipped.
 * Every function below runs past row security, so each has to ask for itself
 * whether the caller belongs to the club whose games it names.
 */
const ROOT = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const INSTALLED = read('tests/unit/fixtures/club-doors-installed-20261231.sql');
const MIGRATION = read(
  'supabase/migrations/20270101041527_only_a_clubs_players_reach_its_games.sql'
);
const id = (kind: number, n: number) => `${kind}0000000-0000-0000-0000-00000000000${n}`;
const [CLUB, OTHER, UNION, IN_UNION, ARENA] = [1, 2, 3, 4, 5].map((n) => id(1, n));
const [OWNER, MEMBER, OUTSIDER, WAITING, LEFT, UNION_PLAYER] = [1, 2, 3, 4, 5, 6].map((n) =>
  id(2, n)
);
const [TABLE, UNION_TABLE, ARENA_TABLE, LOOSE_TABLE] = [1, 2, 3, 4].map((n) => id(3, n));
const [GAME, EVENT, TEMPLATE] = [id(4, 1), id(5, 1), id(3, 5)];
const AGENT = id(2, 7);

const TABLES = `
  CREATE TABLE public.clubs(id uuid PRIMARY KEY, name text, slug text, owner_id uuid, union_id uuid,
    is_union boolean DEFAULT false, is_public boolean DEFAULT true, asset text DEFAULT 'chips',
    is_platform boolean DEFAULT false, lifecycle_status text DEFAULT 'active', settings jsonb, updated_at timestamptz);
  CREATE TABLE public.unions(id uuid, owner_id uuid);
  CREATE TABLE public.union_admins(union_id uuid, user_id uuid);
  CREATE TABLE public.union_clubs(union_id uuid, club_id uuid);
  CREATE TABLE public.ca_arena_settings(club_id uuid);
  CREATE TABLE public.profiles(id uuid, is_admin boolean DEFAULT false);
  CREATE TABLE public.club_members(club_id uuid, user_id uuid, role text DEFAULT 'player', status text,
    chip_balance numeric DEFAULT 0, joined_at timestamptz DEFAULT now());
  CREATE TABLE public.tables(id uuid, club_id uuid, union_id uuid, tournament_id uuid, status text DEFAULT 'waiting',
    lifecycle text DEFAULT 'live', is_deleted boolean DEFAULT false, is_template boolean,
    bomb_pot_enabled boolean DEFAULT true, bomb_pot_manual_pending boolean, created_by uuid);
  CREATE TABLE public.bomb_pot_manual_requests(table_id uuid, club_id uuid, requested_by uuid);
  CREATE TABLE public.table_seats(table_id uuid, user_id uuid, left_at timestamptz);
  CREATE TABLE public.table_waitlist(table_id uuid, user_id uuid, position integer, status text, created_at timestamptz);
  CREATE TABLE public.cash_games(id uuid, club_id uuid, union_id uuid, variant text, sb numeric, bb numeric,
    closed_at timestamptz, template_name text, enabled boolean, ruleset_snapshot jsonb, cluster_mode text, lightning_enabled boolean);
  CREATE TABLE public.tournaments(id uuid, club_id uuid, union_id uuid, is_private boolean, prize_pool numeric,
    bounty_pool numeric, total_rake numeric, prize_pool_finalized boolean);
  CREATE TABLE public.tournament_escrow(tournament_id uuid, enforced boolean, gross_in numeric, fee_entries_in numeric,
    satellite_in numeric, refund_prize numeric, refund_bounty numeric, overlay_in numeric);
  CREATE TABLE public.spin_bonus_pools(club_id uuid, balance numeric, highest_stake numeric, owner_kind text,
    is_active boolean, activated_at timestamptz, offered_max_stake numeric, seeded_amount numeric,
    required_seed_at_activation numeric, seed_source_wallet text, seed_returned_amount numeric,
    seed_returned_at timestamptz, total_drawn numeric, spin_count integer, bonus_count integer, total_deposited numeric);
  CREATE TABLE public.wheel_configs(host_id uuid);
  CREATE TABLE public.wheel_pools(host_id uuid);
  CREATE TABLE public.diamond_game_configs(host_id uuid, game text);
  CREATE TABLE public.diamond_game_pools(host_id uuid, game text);
  CREATE TABLE public.crash_rounds(host_id uuid);
  CREATE TABLE public.promo_vault_catalog(item_key text);`;

/* The helpers the doors lean on, as production answers them. */
const HELPERS = `
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
    $$ SELECT (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
  CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS
    $$ SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role' $$;
  CREATE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql STABLE AS
    $$ SELECT COALESCE(auth.role(), 'service_role') = 'service_role' $$;
  CREATE FUNCTION public.fn_is_platform_admin() RETURNS boolean LANGUAGE sql STABLE AS
    $$ SELECT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_admin) $$;
  CREATE FUNCTION public.fn_club_scope_ids(p uuid) RETURNS uuid[] LANGUAGE sql STABLE AS
    $$ SELECT CASE WHEN (SELECT is_union FROM public.clubs WHERE id = p)
         THEN ARRAY(SELECT p UNION SELECT id FROM public.clubs WHERE union_id = p) ELSE ARRAY[p] END $$;
  CREATE FUNCTION public.fn_union_oversees_club(c uuid, u uuid) RETURNS boolean LANGUAGE sql STABLE AS
    $$ SELECT EXISTS (SELECT 1 FROM public.unions x JOIN public.clubs k ON k.id = c AND COALESCE(k.union_id, k.id) = x.id
         WHERE x.owner_id = u) $$;
  CREATE FUNCTION public.fn_poker_can_read_games(p_club_id uuid) RETURNS boolean LANGUAGE sql STABLE AS
    $$ SELECT COALESCE((SELECT CASE WHEN c.asset = 'diamonds' THEN EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid())
         ELSE c.lifecycle_status <> 'retired' AND (EXISTS (SELECT 1 FROM public.club_members m
           WHERE m.club_id = ANY (public.fn_club_scope_ids(c.id)) AND m.user_id = auth.uid()
             AND m.status IN ('active','approved')) OR public.fn_union_oversees_club(c.id, auth.uid())) END
         FROM public.clubs c WHERE c.id = p_club_id), false) $$;
  CREATE FUNCTION public.fn_ca_can_read_tournament_roster(p uuid) RETURNS boolean LANGUAGE sql STABLE AS
    $$ SELECT EXISTS (SELECT 1 FROM public.tournaments t WHERE t.id = p
         AND public.fn_poker_can_read_games(COALESCE(t.union_id, t.club_id))) $$;
  CREATE FUNCTION public.is_club_member(c uuid, u uuid) RETURNS boolean LANGUAGE sql STABLE AS
    $$ SELECT EXISTS (SELECT 1 FROM public.club_members WHERE club_id = c AND user_id = u AND status = 'active') $$;
  CREATE FUNCTION public.fn_player_home_club(u uuid, h uuid) RETURNS uuid LANGUAGE sql STABLE AS
    $$ SELECT club_id FROM public.club_members WHERE user_id = u AND status IN ('active','approved')
       ORDER BY chip_balance DESC LIMIT 1 $$;
  CREATE FUNCTION public.fn_seat_club_for_user_membership_unchecked(u uuid, t uuid, c uuid) RETURNS uuid LANGUAGE sql STABLE AS
    $$ SELECT m.club_id FROM public.club_members m JOIN public.clubs k ON k.id = m.club_id
       JOIN public.tables x ON x.id = t AND x.union_id = k.union_id
       WHERE m.user_id = u AND m.status IN ('active','approved') LIMIT 1 $$;
  CREATE FUNCTION public.fn_wheel_host(p_club_id uuid, OUT host_id uuid, OUT host_kind text) LANGUAGE sql STABLE AS
    $$ SELECT COALESCE(c.union_id, c.id), CASE WHEN c.union_id IS NULL THEN 'club' ELSE 'union' END
       FROM public.clubs c WHERE c.id = p_club_id AND c.asset <> 'diamonds' $$;
  CREATE FUNCTION public.fn_spin_reserve_owner(p uuid) RETURNS uuid LANGUAGE sql STABLE AS
    $$ SELECT COALESCE((SELECT union_id FROM public.clubs WHERE id = p), p) $$;
  CREATE FUNCTION public.fn_ca_guarantee_funding(uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
  CREATE FUNCTION public.fn_spin_owner_kind(uuid) RETURNS text LANGUAGE sql AS $$ SELECT 'club'::text $$;
  CREATE FUNCTION public.fn_spin_required_seed(numeric) RETURNS numeric LANGUAGE sql AS $$ SELECT 0::numeric $$;
  CREATE FUNCTION public.fn_spin_seed_instalment(numeric, numeric, numeric) RETURNS numeric LANGUAGE sql AS $$ SELECT 0::numeric $$;
  CREATE FUNCTION public.fn_clone_table_row(uuid, uuid) RETURNS uuid LANGUAGE sql AS $$ SELECT '${TABLE}'::uuid $$;
  CREATE FUNCTION public.fn_can_create_games(c uuid, u uuid) RETURNS boolean LANGUAGE sql STABLE AS
    $$ SELECT CASE WHEN (SELECT union_id FROM public.clubs WHERE id = c) IS NOT NULL THEN false
         ELSE EXISTS (SELECT 1 FROM public.club_members m WHERE m.club_id = c AND m.user_id = u
           AND m.role IN ('owner','co_owner','admin') AND m.status IN ('active','approved')) END $$;
  CREATE FUNCTION public.fn_ca_bridge_rate() RETURNS integer LANGUAGE sql AS $$ SELECT 100 $$;
  CREATE FUNCTION public.fn_ensure_club_wallet(uuid, uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
  CREATE FUNCTION public.fn_tournament_club_for_user(uuid, uuid, uuid) RETURNS uuid LANGUAGE sql AS $$ SELECT $3 $$;
  CREATE FUNCTION public.fn_cash_game_never_moves_players(text, jsonb) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
  CREATE FUNCTION public.fn_cash_game_barred_seconds(uuid, uuid) RETURNS integer LANGUAGE sql AS $$ SELECT NULL::integer $$;`;

const SEED = `
  INSERT INTO public.clubs(id, name, owner_id, union_id, is_union, is_public, asset) VALUES
    ('${CLUB}', 'Alone', '${OWNER}', NULL, false, true, 'chips'),
    ('${OTHER}', 'Other', '${OUTSIDER}', NULL, false, true, 'chips'),
    ('${UNION}', 'Union', NULL, '${UNION}', true, true, 'chips'),
    ('${IN_UNION}', 'In Union', NULL, '${UNION}', false, true, 'chips'),
    ('${ARENA}', 'Arena', NULL, NULL, false, true, 'diamonds');
  INSERT INTO public.profiles(id) SELECT unnest(ARRAY['${OWNER}','${MEMBER}','${OUTSIDER}','${WAITING}','${LEFT}','${UNION_PLAYER}']::uuid[]);
  INSERT INTO public.club_members(club_id, user_id, role, status, chip_balance) VALUES
    ('${CLUB}', '${OWNER}', 'owner', 'active', 0), ('${CLUB}', '${MEMBER}', 'player', 'approved', 50),
    ('${CLUB}', '${WAITING}', 'player', 'pending', 0), ('${CLUB}', '${LEFT}', 'admin', 'suspended', 0),
    ('${OTHER}', '${OUTSIDER}', 'owner', 'active', 500), ('${OTHER}', '${WAITING}', 'player', 'active', 9),
    ('${IN_UNION}', '${UNION_PLAYER}', 'player', 'active', 80);
  INSERT INTO public.tables(id, club_id, union_id) VALUES ('${TABLE}', '${CLUB}', NULL),
    ('${UNION_TABLE}', '${UNION}', '${UNION}'), ('${ARENA_TABLE}', '${ARENA}', NULL), ('${LOOSE_TABLE}', NULL, NULL);
  INSERT INTO public.tables(id, club_id, is_template) VALUES ('${TEMPLATE}', '${CLUB}', true);
  INSERT INTO public.club_members(club_id, user_id, role, status) VALUES ('${CLUB}', '${AGENT}', 'agent', 'active');
  INSERT INTO public.cash_games(id, club_id, enabled, ruleset_snapshot) VALUES ('${GAME}', '${CLUB}', false, '{}');
  INSERT INTO public.tournaments VALUES ('${EVENT}', '${CLUB}', NULL, false, 10, 0, 1, false);
  INSERT INTO public.tournament_escrow VALUES ('${EVENT}', true, 11, 1, 0, 0, 0, 0);
  INSERT INTO public.spin_bonus_pools(club_id, balance, highest_stake, is_active) VALUES ('${CLUB}', 900, 1, true);`;

it('keeps every door of a standalone club to the people in it', () => {
  withScratchPostgres('club-doors-', ({ sql, one }) => {
    sql(`CREATE SCHEMA auth; CREATE SCHEMA smarter_private;
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      SET check_function_bodies = off; ${TABLES} ${HELPERS} ${INSTALLED} ${SEED}`);
    /** One question as one signed-in player: its answer, or the refusal it raised. */
    const as = (who: string, question: string) => {
      const claims = JSON.stringify({ sub: who, role: 'authenticated' });
      try {
        return one(
          `SELECT set_config('request.jwt.claims', '${claims}', false); SELECT ${question}`
        )
          .split('\n')
          .slice(1)
          .join('\n');
      } catch (error) {
        const said = /ERROR:\s+(\w+)/.exec(String((error as { stderr?: string }).stderr));
        return said?.[1] ?? 'failed';
      }
    };
    const wallet = (who: string, table: string) =>
      as(who, `public.fn_seat_club_for_user('${who}', '${table}')`);
    const enters = (who: string) => as(who, `public.fn_ca_entry_scope_ok('${who}', '${CLUB}')`);
    const ok = (who: string, call: string) => as(who, `public.${call} ->> 'ok'`);
    const waits = (who: string) => {
      const answer = as(who, `public.fn_table_waitlist_join('${TABLE}') ->> 'ok'`);
      sql('TRUNCATE public.table_waitlist');
      return answer;
    };
    const lobby = (who: string) => as(who, `public.fn_cash_game_lobby('${GAME}')`);
    const join = (who: string) => as(who, `public.fn_cash_game_join('${GAME}')`);
    const bomb = (who: string) => as(who, `public.fn_request_manual_bomb_pot('${TABLE}') ->> 'ok'`);
    const opens = (who: string) => as(who, `public.fn_launch_table_from_template('${TEMPLATE}')`);
    const rules = (who: string) => as(who, `public.fn_set_club_rules('${CLUB}', 'x')`);
    const sees = (who: string) => as(who, `public.fn_promo_vault_visible('${CLUB}')`);
    const funding = (who: string) =>
      as(who, `public.fn_ca_tournament_prize_funding('${EVENT}') ->> 'collected'`);

    // As production had it: an outsider sits with another club's chips.
    expect(wallet(OUTSIDER, TABLE)).toBe(OTHER);
    // An outsider has no role at all, and an unknown role was not refused.
    expect(bomb(OUTSIDER)).toBe('true');
    expect(rules(OUTSIDER)).toContain(CLUB);
    expect([opens(LEFT), opens(AGENT)], 'left the staff, and an agent').toEqual([TABLE, TABLE]);
    expect([enters(WAITING), enters(LEFT)]).toEqual(['t', 't']);
    expect(waits(OUTSIDER)).toBe('true');
    expect(ok(OUTSIDER, `fn_wheel_state('${CLUB}')`)).toBe('true');
    expect(ok(OUTSIDER, `fn_spin_owner_state('${CLUB}')`)).toBe('true');
    expect(funding(OUTSIDER)).toBe('10.00');
    expect(sees(LEFT)).toBe('t');
    expect(join(OUTSIDER)).toBe('GAME_CLOSED');
    expect(lobby(OUTSIDER)).not.toBe('GAME_NOT_FOUND');

    sql(
      'SET check_function_bodies = off;\n' +
        MIGRATION.replace(/DO \$probe\$[\s\S]*?END \$probe\$;/, '')
    );

    for (const who of [OUTSIDER, WAITING, LEFT, UNION_PLAYER]) {
      expect(wallet(who, TABLE), 'no other wallet pays here').toBe('');
      expect(enters(who)).toBe('f');
      expect(waits(who)).toBe('PRIVATE_MEMBERSHIP_REQUIRED');
      expect(join(who)).toBe('PRIVATE_MEMBERSHIP_REQUIRED');
      expect(lobby(who)).toBe('GAME_NOT_FOUND');
      for (const door of [
        `fn_wheel_state('${CLUB}')`,
        `fn_diamond_game_state('${CLUB}', 'plinko')`,
        `fn_diamond_game_floor('${CLUB}')`,
        `fn_spin_owner_state('${CLUB}')`,
      ])
        expect(ok(who, door), door).toBe('false');
      expect(funding(who)).toBe('');
      expect(as(who, `count(*) FROM public.fn_spin_tier_availability()`)).toBe('0');
      expect(sees(who)).toBe('f');
      expect(as(who, `public.fn_ca_can_review_integrity('${CLUB}')`)).toBe('f');
      expect(rules(who)).toBe('only');
      expect(bomb(who)).toBe('false');
      expect(as(who, `public.fn_update_table_bomb_settings('${TABLE}', '{}') ->> 'reason'`)).toBe(
        'not_authorized'
      );
    }
    // Everybody who belongs keeps what they had.
    expect([opens(OWNER), opens(LEFT), opens(AGENT), opens(OUTSIDER)]).toEqual([
      TABLE,
      ...Array(3).fill('NOT_CLUB_STAFF'),
    ]);
    expect([bomb(OWNER), bomb(MEMBER)]).toEqual(['true', 'false']);
    expect(rules(OWNER)).toContain(CLUB);
    expect(wallet(MEMBER, TABLE)).toBe(CLUB);
    expect(enters(MEMBER)).toBe('t');
    expect(waits(MEMBER)).toBe('true');
    expect(join(MEMBER)).toBe('GAME_CLOSED');
    expect(lobby(MEMBER)).not.toBe('GAME_NOT_FOUND');
    expect(ok(MEMBER, `fn_wheel_state('${CLUB}')`)).toBe('true');
    expect(ok(OWNER, `fn_spin_owner_state('${CLUB}')`)).toBe('true');
    expect(funding(MEMBER)).toBe('10.00');
    expect(as(MEMBER, `count(*) FROM public.fn_spin_tier_availability()`)).toBe('1');
    expect(sees(MEMBER)).toBe('t');
    // A union's games stay one floor, and the Arena and a loose table stay open.
    expect(wallet(UNION_PLAYER, UNION_TABLE)).toBe(IN_UNION);
    expect(wallet(OUTSIDER, ARENA_TABLE)).toBe(ARENA);
    expect(wallet(OUTSIDER, LOOSE_TABLE)).toBe(OTHER);
    // The server's own work on a game already under way is not judged again.
    expect(one(`SELECT public.fn_ca_entry_scope_ok('${LEFT}', '${CLUB}')`)).toBe('t');
    expect(one(`SELECT smarter_private.caller_may_see_club('${CLUB}')`)).toBe('t');
    expect(
      one(
        `SELECT has_function_privilege('authenticated', 'public.fn_player_home_club(uuid,uuid)', 'execute')`
      )
    ).toBe('f');
  });
}, 120_000);
