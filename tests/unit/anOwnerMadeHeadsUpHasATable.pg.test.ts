import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  chmodSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';

/**
 * AN OWNER'S HEADS UP OR SPIN HAS A TABLE TO SIT AT (2026-12-31), on real
 * isolated PostgreSQL. These games are entered by taking a seat, and the
 * owner's door wrote the event without a table: POW poker's "Nightly sit&go"
 * and "Nightly turbo" could never be entered by anyone.
 */
const ROOT = resolve(__dirname, '../..');
const DIR = resolve(ROOT, 'supabase/migrations');
const MIG = readFileSync(
  resolve(
    DIR,
    readdirSync(DIR).find((f) => f.endsWith('_an_owner_made_heads_up_or_spin_has_its_table.sql'))!
  ),
  'utf8'
);
const WINNER_TAKES_ALL = readFileSync(
  resolve(
    DIR,
    readdirSync(DIR).find((f) => f.endsWith('_an_owner_made_heads_up_is_winner_takes_all.sql'))!
  ),
  'utf8'
);
const CLUB = 'c1000000-0000-4000-8000-000000000001';
const OWNER = 'a1000000-0000-4000-8000-000000000001';
const WAITING = '7bfbd304-f829-49e4-855b-846af6883af9';

/** Production's owner door, byte for byte, on 2026-12-31. */
const OWNER_DOOR = `CREATE OR REPLACE FUNCTION public.fn_create_tournament_governed_legacy(p_club_id uuid, p_config jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid          uuid := auth.uid();
  v_id           uuid;
  v_total        numeric;
  v_buy_in       numeric;
  v_fee          numeric;
  v_max_players  int;
  v_min_players  int;
  v_type         text;
  v_variant      text;
  v_start        timestamptz;
  v_payouts      jsonb;
  v_blinds       jsonb;
  v_pct_total    numeric;
  v_is_bounty    boolean;
  v_bounty       numeric;
  v_union_id     uuid;
  v_is_private   boolean;
  v_action_time    int;
  v_table_size     int;
  v_addon_break    int;
  v_early_chips    int;
  v_restart_every  int;
  v_sync_breaks    boolean;
  v_max_rebuys     int;
  v_max_reentries  int;
  v_is_multi_day   boolean;
  v_total_days     int;
  v_mb_min_mult    numeric;
  v_mb_max_mult    numeric;
  v_mb_min_money   numeric := 0;
  v_mb_max_money   numeric := 0;
  v_sat_target     uuid;
  v_sat_seats      int;
  v_unlimited boolean;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'not_authenticated');
  END IF;

  v_is_private := COALESCE((p_config->>'isPrivate')::boolean, false);
  IF v_is_private THEN
    IF NOT (is_club_admin(p_club_id, v_uid) OR public.fn_can_create_games(p_club_id, v_uid)) THEN
      RETURN jsonb_build_object('success', false, 'error', 'not_authorised');
    END IF;
  ELSIF NOT public.fn_can_create_games(p_club_id, v_uid) THEN
    RETURN jsonb_build_object('success', false, 'error', 'not_authorised');
  END IF;

  -- Keep the database launch boundary aligned with the tournament catalogue.
  -- Authentication and club authority above remain the existing first gates.
  IF p_config IS NOT NULL AND jsonb_typeof(p_config) <> 'object' THEN
    RETURN jsonb_build_object('success', false, 'error', 'invalid_configuration');
  END IF;
  p_config := jsonb_set(COALESCE(p_config, '{}'::jsonb), '{gameVariant}',
    to_jsonb(upper(btrim(COALESCE(p_config->>'gameVariant', 'NLH')))), true);
  IF p_config->>'gameVariant' NOT IN ('NLH','PLO4','PLO5','PLO6','PLO8','SHORT_DECK','FLH','FLO8') THEN
    RETURN jsonb_build_object('success', false, 'error', 'unsupported_tournament_variant');
  END IF;

  IF lower(COALESCE(p_config->>'type','mtt'))='spin'
     AND p_config->>'gameVariant' NOT IN ('NLH','PLO4','PLO5','PLO6') THEN
    RETURN jsonb_build_object('success', false, 'error', 'unsupported_spin_variant');
  END IF;

  v_unlimited:=public.fn_ca_new_tournament_is_unlimited(
    jsonb_build_object('tournament_type',CASE WHEN p_config->>'type'='sng' THEN 'SNG'
      WHEN p_config->>'type'='spin' THEN 'SPIN' ELSE 'MTT' END,
      'satellite_target_id',NULLIF(p_config->>'satelliteTargetId','')));
  IF v_unlimited AND NULLIF(p_config->>'satelliteTargetId','') IS NOT NULL
     AND COALESCE(p_config->>'type','mtt') IN ('sng','spin') THEN
    RETURN jsonb_build_object('success',false,'error','satellite_requires_scheduled_mtt_config');
  END IF;
  v_total := COALESCE((p_config->>'buyIn')::numeric, 0);
  IF v_total < 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'buy_in_must_not_be_negative');
  END IF;
  IF v_total <> round(v_total) THEN
    RETURN jsonb_build_object('success', false, 'error', 'buy_in_must_be_whole');
  END IF;

  v_fee    := LEAST(v_total, GREATEST(0, trunc(v_total * (CASE WHEN NOT v_unlimited AND COALESCE((p_config->>'maxPlayers')::int, 0) BETWEEN 1 AND 2 THEN 0.05 ELSE 0.1 END) * 100 + 0.000001) / 100));
  v_buy_in := v_total - v_fee;

  v_max_players := CASE WHEN v_unlimited THEN NULL ELSE COALESCE((p_config->>'maxPlayers')::int, 0) END;
  IF NOT v_unlimited AND v_max_players <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'max_players_must_be_positive');
  END IF;
  v_min_players := GREATEST(COALESCE((p_config->>'minPlayers')::int, 3),CASE WHEN v_unlimited THEN 3 ELSE 2 END);
  IF NOT v_unlimited AND v_min_players > v_max_players THEN
    v_min_players := v_max_players;
  END IF;

  v_type := COALESCE(p_config->>'type', 'mtt');
  v_variant := CASE v_type
                 WHEN 'sng' THEN 'sng'
                 WHEN 'spin' THEN 'spin'
                 WHEN 'bounty' THEN 'bounty'
                 WHEN 'progressive_bounty' THEN 'progressive_bounty'
                 WHEN 'mystery_bounty' THEN 'mystery_bounty'
                 WHEN 'satellite' THEN 'satellite'
                 ELSE 'freezeout'
               END;

  IF v_type = 'spin' THEN
    v_fee    := 0;
    v_buy_in := v_total;
  END IF;

  v_blinds  := COALESCE(p_config->'blindStructure', '[]'::jsonb);
  v_payouts := COALESCE(p_config->'payoutStructure', '[]'::jsonb);

  IF jsonb_array_length(v_blinds) = 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'blind_structure_required');
  END IF;
  IF jsonb_array_length(v_payouts) = 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'payout_structure_required');
  END IF;

  SELECT COALESCE(SUM((e->>'percentage')::numeric), 0) INTO v_pct_total
    FROM jsonb_array_elements(v_payouts) e;
  IF abs(v_pct_total - 100) > 1 THEN
    RETURN jsonb_build_object('success', false, 'error', 'payouts_must_total_100',
                              'detail', v_pct_total);
  END IF;

  IF NOT v_unlimited AND jsonb_array_length(v_payouts) > v_max_players THEN
    RETURN jsonb_build_object('success', false, 'error', 'more_paid_places_than_players');
  END IF;

  v_start := COALESCE((p_config->>'startTime')::timestamptz, now() + interval '1 minute');

  v_is_bounty := v_type IN ('bounty', 'progressive_bounty', 'mystery_bounty');
  v_bounty := COALESCE((p_config->>'bountyAmount')::numeric, 0);
  IF v_is_bounty THEN
    IF v_bounty <= 0 THEN
      RETURN jsonb_build_object('success', false, 'error', 'bounty_amount_required');
    END IF;
    IF v_bounty <> round(v_bounty) THEN
      RETURN jsonb_build_object('success', false, 'error', 'bounty_must_be_whole');
    END IF;
    IF v_buy_in - v_bounty < 0 THEN
      RETURN jsonb_build_object('success', false, 'error', 'bounty_exceeds_buy_in');
    END IF;
  END IF;

  v_action_time := LEAST(60, GREATEST(5,  COALESCE((p_config->>'actionTimeSeconds')::int, 15)));
  v_table_size  := LEAST(10, GREATEST(2,  COALESCE((p_config->>'tableSize')::int, 9)));
  v_addon_break := LEAST(10, GREATEST(1,  COALESCE((p_config->>'addonBreakMinutes')::int, 1)));
  v_sync_breaks := COALESCE((p_config->>'synchronizedBreaks')::boolean, true);

  v_early_chips := COALESCE((p_config->>'earlyBirdChips')::int, 0);
  IF v_early_chips < 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'early_bird_chips_must_not_be_negative');
  END IF;

  v_restart_every := NULLIF(p_config->>'restartEveryMinutes', '')::int;
  -- 10080 = one week (Dan 2026-09-03: MTTs repeat weekly, as a Create Event
  -- checkbox). Was 1440; a day was never long enough for a weekly event.
  IF v_restart_every IS NOT NULL AND (v_restart_every < 5 OR v_restart_every > 10080) THEN
    RETURN jsonb_build_object('success', false, 'error', 'restart_every_minutes_out_of_range');
  END IF;

  v_max_rebuys    := NULLIF(p_config->>'maxRebuys', '')::int;
  v_max_reentries := NULLIF(p_config->>'maxReentries', '')::int;

  v_is_multi_day := COALESCE((p_config->>'isMultiDay')::boolean, false);
  v_total_days   := NULLIF(p_config->>'totalDays', '')::int;
  IF v_is_multi_day THEN
    IF v_total_days IS NULL OR v_total_days < 2 OR v_total_days > 7 THEN
      RETURN jsonb_build_object('success', false, 'error', 'total_days_out_of_range');
    END IF;
  ELSE
    v_total_days := 1;
  END IF;

  v_mb_min_mult := NULLIF(p_config->>'mysteryBountyMin', '')::numeric;
  v_mb_max_mult := NULLIF(p_config->>'mysteryBountyMax', '')::numeric;
  IF (v_mb_min_mult IS NOT NULL OR v_mb_max_mult IS NOT NULL)
     AND v_type <> 'mystery_bounty' THEN
    RETURN jsonb_build_object('success', false, 'error', 'mystery_range_requires_mystery_bounty');
  END IF;
  IF v_type = 'mystery_bounty' THEN
    v_mb_min_mult := COALESCE(v_mb_min_mult, 0.5);
    v_mb_max_mult := COALESCE(v_mb_max_mult, 13);
    IF v_mb_min_mult <= 0 OR v_mb_max_mult < v_mb_min_mult THEN
      RETURN jsonb_build_object('success', false, 'error', 'mystery_bounty_range_invalid');
    END IF;
    v_mb_min_money := round(v_bounty * v_mb_min_mult, 2);
    v_mb_max_money := round(v_bounty * v_mb_max_mult, 2);
  END IF;

  v_sat_target := NULLIF(p_config->>'satelliteTargetId', '')::uuid;
  v_sat_seats  := NULLIF(p_config->>'satelliteSeats', '')::int;
  IF v_sat_seats IS NOT NULL THEN
    IF v_sat_seats < 1 THEN
      RETURN jsonb_build_object('success', false, 'error', 'satellite_seats_invalid');
    END IF;
    IF v_sat_target IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'satellite_seats_requires_target');
    END IF;
  END IF;

  SELECT u.id INTO v_union_id FROM unions u
   WHERE u.id = (SELECT COALESCE(c.union_id,
                        (SELECT uc.union_id FROM union_clubs uc WHERE uc.club_id = c.id LIMIT 1))
                   FROM clubs c WHERE c.id = p_club_id);

  IF (COALESCE((p_config->>'freeBuy')::boolean,false) OR COALESCE((p_config->>'addOnFromStart')::boolean,false))
     AND NOT COALESCE(public.fn_is_free_buy_event((v_buy_in),(v_fee),(CASE WHEN v_type = 'sng' THEN 'SNG' WHEN v_type = 'spin' THEN 'SPIN' ELSE 'MTT' END),(v_variant)),false) THEN
    RAISE EXCEPTION 'Free Buy creation options require an eligible free-entry tournament' USING ERRCODE='22023';
  END IF;
  INSERT INTO tournaments (
    club_id, name, game_type, variant, tournament_type,
    buy_in_amount, buy_in_fee, starting_chips,
    max_players, min_players, current_players, status,
    blind_structure, payout_structure, guaranteed_prize,
    late_reg_levels, late_reg_mins, rebuy_levels,
    start_time,
    is_rebuy, is_reentry, rebuy_cost, rebuy_chips,
    add_on_available, addon_cost, addon_chips, addon_levels,
    is_bounty, bounty_amount, is_pko, is_mystery_bounty,
    spin_type, satellite_target_id, is_xmtt, union_id, is_private,
    short_description, is_vip_only, ban_chat, all_in_or_fold, label_as_new,
    hide_club_name, action_time_seconds, table_size, accelerated_mtt,
    addon_break_minutes, big_blind_ante, authorized_to_register,
    early_bird_enabled, early_bird_chips, bubble_protection,
    final_table_deal_enabled, restart_every_minutes, synchronized_breaks,
    max_rebuys, max_reentries, is_multi_day, total_days,
    mystery_bounty_min, mystery_bounty_max, is_pinned, satellite_seats
  ,
    free_buy, addon_from_start
  ) VALUES (
    p_club_id,
    COALESCE(NULLIF(trim(p_config->>'name'), ''), 'Tournament'),
    COALESCE(p_config->>'gameVariant', 'NLH'),
    v_variant,
    CASE WHEN v_type = 'sng' THEN 'SNG' WHEN v_type = 'spin' THEN 'SPIN' ELSE 'MTT' END,
    v_buy_in, v_fee,
    COALESCE((p_config->>'startingStack')::int, 10000),
    v_max_players, v_min_players, 0, 'REGISTERING',
    v_blinds::text, v_payouts::text,
    GREATEST(0, round(COALESCE((p_config->>'guaranteedPrize')::numeric, 0))),
    COALESCE((p_config->>'lateRegistrationLevels')::int, 0),
    COALESCE((p_config->>'lateRegistrationMinutes')::int, 0),
    COALESCE((p_config->>'lateRegistrationLevels')::int, 0),
    v_start,
    COALESCE((p_config->>'isRebuy')::boolean, false),
    COALESCE((p_config->>'isReentry')::boolean, false),
    GREATEST(0, round(COALESCE((p_config->>'rebuyCost')::numeric, 0))),
    COALESCE((p_config->>'rebuyChips')::int, 0),
    COALESCE((p_config->>'addOnAvailable')::boolean, false),
    GREATEST(0, round(COALESCE((p_config->>'addOnCost')::numeric, 0))),
    COALESCE((p_config->>'addOnChips')::int, 0),
    COALESCE((p_config->>'addOnLevels')::int, 1),
    v_is_bounty, v_bounty,
    v_type = 'progressive_bounty',
    v_type = 'mystery_bounty',
    CASE WHEN v_type = 'spin' THEN COALESCE(p_config->>'spinType', 'standard') ELSE NULL END,
    v_sat_target,
    COALESCE((p_config->>'isXmtt')::boolean, false),
    CASE WHEN v_is_private THEN NULL ELSE v_union_id END,
    v_is_private,
    NULLIF(trim(COALESCE(p_config->>'shortDescription', '')), ''),
    COALESCE((p_config->>'isVipOnly')::boolean, false),
    -- TOURNAMENT CHAT IS OFF BY DEFAULT (2026-10-11): unless the host says,
    -- only a Spin or a Sit N Go starts with chat on.
    COALESCE((p_config->>'banChat')::boolean, v_type NOT IN ('sng', 'spin')),
    COALESCE((p_config->>'allInOrFold')::boolean, false),
    COALESCE((p_config->>'labelAsNew')::boolean, false),
    COALESCE((p_config->>'hideClubName')::boolean, false),
    v_action_time, v_table_size,
    COALESCE((p_config->>'acceleratedMtt')::boolean, false),
    v_addon_break,
    COALESCE((p_config->>'bigBlindAnte')::boolean, false),
    COALESCE((p_config->>'authorizedToRegister')::boolean, false),
    COALESCE((p_config->>'earlyBirdEnabled')::boolean, false),
    v_early_chips,
    COALESCE((p_config->>'bubbleProtection')::boolean, false),
    COALESCE((p_config->>'finalTableDealEnabled')::boolean, false),
    v_restart_every, v_sync_breaks,
    v_max_rebuys, v_max_reentries,
    v_is_multi_day, v_total_days,
    v_mb_min_money, v_mb_max_money,
    COALESCE((p_config->>'isFeatured')::boolean, false),
    v_sat_seats
  ,
    COALESCE((p_config->>'freeBuy')::boolean, false),
    COALESCE((p_config->>'addOnFromStart')::boolean, false)
  )
  RETURNING id INTO v_id;

  RETURN jsonb_build_object('success', true, 'tournament_id', v_id,
                            'buy_in', v_total, 'buy_in_fee', v_fee,
                            'status', 'REGISTERING');
END;
$function$;`;

const STUB = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth; CREATE SCHEMA smarter_private;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql
  AS $$ SELECT NULLIF(current_setting('test.uid', true), '')::uuid $$;
CREATE TABLE public.unions (id uuid PRIMARY KEY);
CREATE TABLE public.clubs (id uuid PRIMARY KEY, union_id uuid);
CREATE TABLE public.union_clubs (club_id uuid, union_id uuid);
CREATE TABLE public.tournaments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  club_id uuid,
  name text,
  game_type text,
  variant text,
  tournament_type text,
  buy_in_amount numeric,
  buy_in_fee numeric,
  starting_chips integer,
  max_players integer,
  min_players integer,
  current_players integer,
  status text,
  blind_structure text,
  payout_structure text,
  guaranteed_prize numeric,
  late_reg_levels integer,
  late_reg_mins integer,
  rebuy_levels integer,
  start_time timestamptz,
  is_rebuy boolean,
  is_reentry boolean,
  rebuy_cost numeric,
  rebuy_chips integer,
  add_on_available boolean,
  addon_cost numeric,
  addon_chips integer,
  addon_levels integer,
  is_bounty boolean,
  bounty_amount numeric,
  is_pko boolean,
  is_mystery_bounty boolean,
  spin_type text,
  satellite_target_id uuid,
  is_xmtt boolean,
  union_id uuid,
  is_private boolean,
  short_description text,
  is_vip_only boolean,
  ban_chat boolean,
  all_in_or_fold boolean,
  label_as_new boolean,
  hide_club_name boolean,
  action_time_seconds integer,
  table_size integer,
  accelerated_mtt boolean,
  addon_break_minutes integer,
  big_blind_ante boolean,
  authorized_to_register boolean,
  early_bird_enabled boolean,
  early_bird_chips integer,
  bubble_protection boolean,
  final_table_deal_enabled boolean,
  restart_every_minutes integer,
  synchronized_breaks boolean,
  max_rebuys integer,
  max_reentries integer,
  is_multi_day boolean,
  total_days integer,
  mystery_bounty_min numeric,
  mystery_bounty_max numeric,
  is_pinned boolean,
  satellite_seats integer,
  free_buy boolean,
  addon_from_start boolean);
CREATE TABLE public.tables (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), club_id uuid, tournament_id uuid,
  name text NOT NULL, game_type text, game_variant text, stakes text, small_blind numeric(15,2),
  big_blind numeric(15,2), min_buy_in numeric(15,2), max_buy_in numeric(15,2), max_players integer,
  current_players integer, status text, is_deleted boolean DEFAULT false);
CREATE TABLE smarter_private.tournament_create_receipts (request_id uuid, tournament_id uuid);
CREATE FUNCTION public.fn_can_create_games(uuid, uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE FUNCTION public.is_club_admin(uuid, uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE FUNCTION public.fn_is_free_buy_event(numeric, numeric, text, text) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE FUNCTION public.fn_ca_new_tournament_is_unlimited(p jsonb) RETURNS boolean LANGUAGE sql
  AS $$ SELECT p->>'tournament_type' = 'MTT' $$;
CREATE FUNCTION public.fn_ca_tournament_recorded_seat_first(p uuid, boolean) RETURNS boolean LANGUAGE sql
  AS $$ SELECT tournament_type = 'SPIN' OR (tournament_type = 'SNG' AND max_players BETWEEN 1 AND 2)
          FROM public.tournaments WHERE id = p $$;
${OWNER_DOOR}
INSERT INTO public.clubs VALUES ('${CLUB}', NULL);
INSERT INTO public.tournaments (id, club_id, name, game_type, tournament_type, status, max_players, blind_structure)
  VALUES ('${WAITING}', '${CLUB}', 'Nightly sit&go', 'NLH', 'SNG', 'REGISTERING', 2,
    '[{"level":1,"smallBlind":10,"bigBlind":20}]');
INSERT INTO smarter_private.tournament_create_receipts VALUES (gen_random_uuid(), '${WAITING}');
`;

it('opens the table with the event, for every game that is entered by taking a seat', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the owner table regression');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'owner-table-'));
  if (asRoot) chmodSync(scratch, 0o777);
  const socket = scratchPostgresSocket();
  const data = resolve(scratch, 'data');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LC_ALL: 'C',
    PGHOST: socket,
    PGPORT: SCRATCH_POSTGRES_PORT,
    PGDATABASE: 'postgres',
    PGUSER: asRoot ? 'nobody' : process.env.USER || 'runner',
    PGSSLMODE: 'disable',
  };
  delete env.PGSERVICE;
  delete env.PGSERVICEFILE;
  const run = (cmd: string, args: string[], input?: string) => {
    const drop = asRoot && cmd !== 'psql';
    return execFileSync(
      drop ? 'runuser' : `${bin}/${cmd}`,
      drop ? ['-u', 'nobody', '--', `${bin}/${cmd}`, ...args] : args,
      {
        cwd: scratch,
        env,
        input,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
      }
    );
  };
  const sql = (text: string) => run('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-q'], text);
  const one = (text: string) =>
    run('psql', ['-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', text]).trim();
  let started = false;
  try {
    run('initdb', ['-D', data, '-A', 'trust']);
    const log = resolve(scratch, 'postgres.log');
    showServerLogWhenStartFails(log, () =>
      run('pg_ctl', [
        '-D',
        data,
        '-l',
        log,
        '-o',
        scratchPostgresListenOptions(socket),
        '-w',
        'start',
      ])
    );
    started = true;
    sql(STUB);
    /** What an owner's form sends, as the owner, and what it left behind. */
    const create = (
      type: string,
      seats: number,
      blinds = '[{"smallBlind":25,"bigBlind":50}]',
      payouts = '[{"place":1,"percentage":100}]'
    ) => {
      const made = JSON.parse(
        one(`SELECT set_config('test.uid','${OWNER}',false); SELECT public.fn_create_tournament_governed_legacy('${CLUB}',
          jsonb_build_object('type','${type}','name','Owner ${type}','buyIn',10,'maxPlayers',${seats},'minPlayers',2,
            'tableSize',${seats},'gameVariant','PLO4','blindStructure','${blinds}'::jsonb,
            'payoutStructure','${payouts}'::jsonb))`)
          .split('\n')
          .pop()!
      ) as { success: boolean; tournament_id: string };
      expect(made.success).toBe(true);
      return one(`SELECT string_agg(concat_ws('|', club_id, name, game_type, game_variant, stakes, max_players,
        current_players, status), ',') FROM public.tables WHERE tournament_id='${made.tournament_id}'`);
    };
    expect(create('sng', 2), 'the defect: no table to sit at').toBe('');

    sql(MIG);
    const row = (type: string, seats: number) =>
      `${CLUB}|Owner ${type}|tournament|plo4|25/50|${seats}|0|waiting`;
    expect(create('sng', 2)).toBe(row('sng', 2));
    expect(create('spin', 3)).toBe(row('spin', 3));
    // Entered by registering: the launch seats these, so no table is opened early.
    expect(create('sng', 6)).toBe('');
    expect(create('mtt', 0)).toBe('');

    // The game already waiting was given one table, and asking again opens no second.
    const waiting = `SELECT count(*) FROM public.tables WHERE tournament_id='${WAITING}'`;
    expect(one(waiting)).toBe('1');
    expect(one(`SELECT public.fn_ca_open_seat_first_table('${WAITING}') IS NOT NULL`)).toBe('t');
    expect(one(waiting)).toBe('1');

    // An event whose table cannot be opened is not created either.
    const events = one('SELECT count(*) FROM public.tournaments');
    expect(() => create('sng', 2, '[{"smallBlind":0,"bigBlind":0}]')).toThrow(/INVALID_BLINDS/);
    expect(one('SELECT count(*) FROM public.tournaments')).toBe(events);
    // The form sent the six-seat payout for two players; the door pays the winner.
    const paid = () =>
      one(`SELECT string_agg(max_players || ':' || jsonb_array_length(payout_structure::jsonb), ',' ORDER BY max_players)
             FROM public.tournaments WHERE name = 'Owner sng'`);
    const sixSeat = '[{"place":1,"percentage":65},{"place":2,"percentage":35}]';
    sql('DELETE FROM public.tournaments');
    create('sng', 2, undefined, sixSeat);
    expect(paid(), 'the defect: the loser is paid').toBe('2:2');
    sql(WINNER_TAKES_ALL);
    sql('DELETE FROM public.tournaments');
    create('sng', 2, undefined, sixSeat);
    create('sng', 6, undefined, sixSeat);
    expect(paid()).toBe('2:1,6:2');

    // A player cannot call either door directly.
    expect(
      one(
        `SELECT has_function_privilege('authenticated','public.fn_ca_open_seat_first_table(uuid)','EXECUTE')`
      )
    ).toBe('f');
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
  }
}, 120_000);
