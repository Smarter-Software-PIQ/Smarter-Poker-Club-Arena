import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';

/**
 * THE SEAT DOORS ASK THE ONE QUESTION (2027-01-02), on real isolated PostgreSQL
 * with production's own function bodies.
 *
 * Three functions kept a private copy of a question another function already
 * answers, and each copy was wrong:
 *  - the rebuy seat counted the chips bought in without the Early Bird bonus,
 *    so three players in two Alaska Aces events were refused a rebuy;
 *  - the original paid entry kept the same sum, and refused every bonus event;
 *  - the seat-move guard called a promo locked until the sweep closed it, so a
 *    busted player's chair could not be given up for five minutes.
 */
const ROOT = resolve(__dirname, '../..');
const DIR = resolve(ROOT, 'supabase/migrations');
const files = readdirSync(DIR);
const migration = (suffix: string) =>
  readFileSync(resolve(DIR, files.find((f) => f.endsWith(suffix))!), 'utf8');
const SEAT_MIG = migration('_a_rebuy_is_seated_against_the_one_chip_supply.sql');
const PROMO_MIG = migration('_a_freed_promo_never_holds_a_busted_seat.sql');
const SUPPLY_MIG = migration('_the_chip_supply_counts_the_early_bird_bonus.sql');
const PAID_MIG = migration('_an_original_paid_entry_reads_the_one_chip_supply.sql');
/** Production's third copy of the sum on 2027-01-02. */
const PAID_ENTRY = (
  JSON.parse(
    readFileSync(resolve(ROOT, 'scripts/ci/fixtures/one-chip-supply/preimages.json'), 'utf8')
  ) as Record<string, string>
)['public.fn_ca_resume_original_paid_tournament_entry(uuid,jsonb)'];
const md5 = (text: string) => createHash('md5').update(text).digest('hex');

/** Production's seat door on 2027-01-02, already captured for another law. */
const SEAT_DOOR = (() => {
  const found: string[] = [];
  const walk = (value: unknown): void => {
    if (typeof value === 'string') {
      if (
        value.startsWith(
          'CREATE OR REPLACE FUNCTION public.fn_ca_assign_tournament_player_seat_locked('
        )
      )
        found.push(value);
    } else if (value && typeof value === 'object') Object.values(value).forEach(walk);
  };
  walk(
    JSON.parse(
      readFileSync(resolve(ROOT, 'scripts/ci/fixtures/rebuy-never-pauses/preimages.json'), 'utf8')
    )
  );
  return found[0];
})();
/** The guard as 20261121182315 installed it, unchanged on production until now. */
const PROMO_GUARD =
  /CREATE OR REPLACE FUNCTION smarter_private\.fn_moved_seat_leaves_no_locked_promo_position\(\)[\s\S]*?\$function\$[\s\S]*?\$function\$/.exec(
    migration('_a_moved_seat_never_leaves_a_locked_promo_position.sql')
  )![0];
/** The supply before the bonus was counted; 20261230225908 is applied to it. */
const SUPPLY_BEFORE = /const INSTALLED = `([\s\S]*?)`;/.exec(
  readFileSync(resolve(ROOT, 'tests/unit/theChipSupplyCountsTheEarlyBirdBonus.pg.test.ts'), 'utf8')
)![1];

const EVENT = '8f731583-f023-4d98-8ca7-94a960668343';
const TABLE = 'b0000000-0000-4000-8000-000000000001';
const player = (n: number) => `a0000000-0000-4000-8000-00000000000${n}`;
const CLUB = 'c0000000-0000-4000-8000-000000000001';
const OTHER_TABLE = 'b0000000-0000-4000-8000-000000000002';
const GRANT = 'd0000000-0000-4000-8000-000000000001';

const SCHEMA = `
CREATE ROLE service_role;
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE SCHEMA smarter_private;
CREATE TABLE public.tournaments (id uuid PRIMARY KEY, status text, start_time timestamptz,
  starting_chips integer, rebuy_chips integer, addon_chips integer,
  early_bird_enabled boolean, early_bird_chips integer);
CREATE TABLE public.tournament_players (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id uuid, user_id uuid, status text, chips integer, table_id uuid, seat_number integer,
  club_id uuid, rebuys integer DEFAULT 0, add_on boolean DEFAULT false,
  rebuy_prompt_until timestamptz, registered_at timestamptz);
CREATE TABLE public.tournament_felt_supply_acknowledgements (tournament_id uuid PRIMARY KEY, chips numeric);
CREATE TABLE public.tables (id uuid PRIMARY KEY, tournament_id uuid, status text, is_deleted boolean,
  max_players integer, current_players integer, updated_at timestamptz);
CREATE TABLE public.table_seats (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), table_id uuid, user_id uuid,
  player_id uuid, member_id uuid, seat_number integer, stack numeric, status text, joined_at timestamptz,
  left_at timestamptz, is_sitting_out boolean, is_away boolean, leave_pending boolean,
  scheduled_leave_hands integer, horse_id uuid, auto_rebuy boolean, time_bank_remaining integer,
  time_bank_uses_remaining integer, club_id uuid, sit_out_at timestamptz, entry_hold text,
  entry_post_agreed boolean);
CREATE TABLE public.profiles (id uuid PRIMARY KEY, is_horse boolean);
CREATE TABLE public.tournament_knockout_candidates (id uuid, state text, resolved_at timestamptz,
  tournament_id uuid, eliminated_user_id uuid);
CREATE TABLE public.tournament_paid_stack_custody_receipts (id uuid, transaction_id xid8, state text,
  tournament_id uuid, user_id uuid, candidate_id uuid, destination_table_id uuid,
  destination_seat_number integer, grant_chips numeric, live_chips_before numeric, funded_supply numeric,
  expected jsonb);
CREATE FUNCTION public.fn_ca_tournament_seat_cap(uuid) RETURNS integer LANGUAGE sql AS 'SELECT 9';
CREATE FUNCTION public.fn_seat_club_for_user(uuid,uuid,uuid) RETURNS uuid LANGUAGE sql AS 'SELECT $3';
${SUPPLY_BEFORE}
${SEAT_DOOR};
REVOKE ALL ON FUNCTION public.fn_ca_assign_tournament_player_seat_locked(uuid,uuid,uuid,integer) FROM PUBLIC;

-- QUICKSHOP NEW YEARS TURBO: six entries of 10,000, one of them early (1,000).
INSERT INTO public.tournaments VALUES ('${EVENT}','RUNNING','2027-01-01 00:31Z',10000,10000,0,true,1000);
INSERT INTO public.tables VALUES ('${TABLE}','${EVENT}','running',false,9,5,now()),
  ('${OTHER_TABLE}',NULL,'running',false,9,1,now());
INSERT INTO public.profiles SELECT ('a0000000-0000-4000-8000-00000000000'||n)::uuid,false FROM generate_series(1,6) n;
INSERT INTO public.tournament_players(tournament_id,user_id,status,chips,club_id,registered_at,table_id,seat_number)
  SELECT '${EVENT}',('a0000000-0000-4000-8000-00000000000'||n)::uuid,'playing',
         CASE WHEN n=6 THEN 0 WHEN n=5 THEN 21000 ELSE 10000 END,'${CLUB}',
         CASE WHEN n=1 THEN '2027-01-01 00:10Z'::timestamptz ELSE '2027-01-01 00:40Z'::timestamptz END,
         CASE WHEN n<6 THEN '${TABLE}'::uuid END, CASE WHEN n<6 THEN n END
    FROM generate_series(1,6) n;
-- Player 6 is out; the 61,000 chips are all with the other five.
INSERT INTO public.table_seats(table_id,user_id,seat_number,stack,status,joined_at)
  SELECT table_id,user_id,seat_number,chips,'active',now() FROM public.tournament_players WHERE table_id IS NOT NULL;

CREATE TABLE public.ca_promo_play_through_grants (id uuid PRIMARY KEY, club_id uuid, user_id uuid,
  closed_at timestamptz, state text);
CREATE TABLE public.ca_promo_principal_custody (grant_id uuid, kind text, entity_id uuid, amount numeric);
CREATE TABLE public.ca_promo_profit_custody (grant_id uuid, club_id uuid, user_id uuid, kind text, entity_id uuid, amount numeric);
CREATE TABLE public.ca_promo_profit_gates (grant_id uuid, unlocked_at timestamptz);
CREATE TABLE public.ca_promo_profit_overrides (grant_id uuid);
CREATE TABLE public.ca_promo_integrity_custody (case_id uuid, club_id uuid, user_id uuid, kind text, entity_id uuid, amount numeric);
CREATE TABLE public.ca_promo_integrity_releases (case_id uuid);
-- Production's rule: only locked and expired_pending count, whatever closed_at says.
CREATE FUNCTION public.fn_ca_promo_locked_at(p_club uuid,p_user uuid,p_kind text,p_entity uuid) RETURNS numeric
 LANGUAGE sql STABLE AS $f$ SELECT COALESCE(sum(c.amount),0) FROM public.ca_promo_principal_custody c
  JOIN public.ca_promo_play_through_grants g ON g.id=c.grant_id WHERE g.club_id=p_club AND g.user_id=p_user
   AND g.closed_at IS NULL AND g.state IN ('locked','expired_pending') AND c.kind=p_kind AND c.entity_id=p_entity $f$;
${PROMO_GUARD};
REVOKE ALL ON FUNCTION smarter_private.fn_moved_seat_leaves_no_locked_promo_position() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER zz_moved_seat_leaves_no_locked_promo_position
 AFTER UPDATE OF user_id, left_at, table_id ON public.table_seats DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
 WHEN (OLD.user_id IS NOT NULL AND OLD.left_at IS NULL)
 EXECUTE FUNCTION smarter_private.fn_moved_seat_leaves_no_locked_promo_position();
`;

const bin = [
  '/opt/homebrew/opt/postgresql@17/bin',
  '/opt/homebrew/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/18/bin',
  '/usr/lib/postgresql/16/bin',
  '/usr/bin',
].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
const socket = scratchPostgresSocket();
let scratch = '';
let data = '';
let started = false;
const run = (cmd: string, args: string[], input?: string) => {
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
  const drop = asRoot && cmd !== 'psql';
  return execFileSync(
    drop ? 'runuser' : `${bin}/${cmd}`,
    drop ? ['-u', 'nobody', '--', `${bin}/${cmd}`, ...args] : args,
    { cwd: scratch, env, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }
  );
};
const sql = (text: string) => run('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-q'], text);
const one = (text: string) =>
  run('psql', ['-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', text]).trim();

beforeAll(() => {
  if (!bin) throw new Error('PostgreSQL binaries are required for the seat door regression');
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  scratch = mkdtempSync(resolve(cache, 'seat-doors-'));
  if (asRoot) chmodSync(scratch, 0o777);
  data = resolve(scratch, 'data');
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
  sql(SCHEMA);
  sql(SUPPLY_MIG);
}, 120_000);

afterAll(() => {
  if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

it('starts from the bodies production ran on 2027-01-02', () => {
  expect(md5(SEAT_DOOR)).toBe('c83851e8368aac76fd055357943041a7');
  expect(md5(`${PROMO_GUARD}\n`)).toBe('d204597ebed5d963b09b6871ef1da95b');
});

describe('a rebuy is seated against the one chip supply', () => {
  /** The purchase has counted the rebuy and set the stack; the chair is asked for. */
  const rebuy = (chips = 10_000) =>
    JSON.parse(
      run(
        'psql',
        ['-X', '-At', '-q', '-v', 'ON_ERROR_STOP=1'],
        `BEGIN;
         UPDATE public.tournament_players SET rebuys=rebuys+1, chips=${chips} WHERE user_id='${player(6)}';
         SELECT public.fn_ca_assign_tournament_player_seat_locked('${EVENT}','${player(6)}','${TABLE}',6);
         ROLLBACK;`
      ).trim()
    );

  it('the defect: 71,000 against a count of 70,000', () => {
    expect(rebuy()).toMatchObject({
      ok: false,
      reason: 'tournament_chip_conservation',
      live_total: 61_000,
      bought_in_cap: 70_000,
    });
  });

  it('seats the rebuy once the bonus is counted, and still refuses a chip nobody was given', () => {
    sql(SEAT_MIG);
    expect(rebuy()).toMatchObject({ ok: true, stack: 10_000, seat_number: 6 });
    expect(rebuy(10_001)).toMatchObject({
      ok: false,
      reason: 'tournament_chip_conservation',
      bought_in_cap: 71_000,
    });
    // Without the bonus the count is what it always was.
    sql(`UPDATE public.tournaments SET early_bird_enabled=false`);
    expect(rebuy()).toMatchObject({ ok: false, bought_in_cap: 70_000 });
    sql(`UPDATE public.tournaments SET early_bird_enabled=true`);
    expect(() => sql(SEAT_MIG)).toThrow(/is not the pinned text/);
  });

  it('keeps no second count of the chips', () => {
    const body = one(
      `SELECT pg_get_functiondef('public.fn_ca_assign_tournament_player_seat_locked(uuid,uuid,uuid,integer)'::regprocedure)`
    );
    expect(body).toContain('v_cap_chips:=public.fn_ca_tournament_chip_supply(p_tournament_id)');
    expect(body).not.toMatch(/rebuy_chips|addon_chips/);
  });
});

describe('an original paid entry reads the one chip supply', () => {
  const signature = 'public.fn_ca_resume_original_paid_tournament_entry(uuid,jsonb)';
  /** The lines of the installed function that settle the supply, run on the event above. */
  const settled = () => {
    const body = one(`SELECT pg_get_functiondef('${signature}'::regprocedure)`);
    const from = body.search(/ -- (Funded scoring supply|The one chip supply)/);
    const to = body.indexOf(' actual:=jsonb_build_object(');
    expect(from).toBeGreaterThan(0);
    expect(to).toBeGreaterThan(from);
    return run(
      'psql',
      ['-X', '-At', '-q', '-v', 'ON_ERROR_STOP=1'],
      `DO $block$ DECLARE t uuid:='${EVENT}'; tour public.tournaments; supply numeric;
         acknowledged_supply numeric; acknowledgement jsonb;
       BEGIN SELECT * INTO tour FROM public.tournaments WHERE id=t;
       ${body.slice(from, to)}
       PERFORM set_config('probe.supply',trim_scale(supply)||'/'||trim_scale(acknowledged_supply),false);
       END $block$; SELECT current_setting('probe.supply');`
    ).trim();
  };
  const bonus = (on: boolean) => sql(`UPDATE public.tournaments SET early_bird_enabled=${on}`);

  it('the defect: its own sum never agrees in an event that gave the bonus', () => {
    expect(md5(PAID_ENTRY)).toBe('313a3447d93ec34b8720205a4d3b8a33');
    sql(`SET check_function_bodies=off; ${PAID_ENTRY}`);
    expect(() => settled()).toThrow(/ORIGINAL_PAID_SUPPLY_PROOF_CHANGED/);
    bonus(false);
    expect(settled()).toBe('60000/60000');
    bonus(true);
  });

  it('agrees with the one supply, and keeps an acknowledgement apart', () => {
    sql(`SET check_function_bodies=off; ${PAID_MIG}`);
    expect(settled()).toBe('61000/61000');
    bonus(false);
    expect(settled()).toBe('60000/60000');
    sql(`INSERT INTO public.tournament_felt_supply_acknowledgements VALUES ('${EVENT}',2500)`);
    expect(settled()).toBe('60000/62500');
    sql(`DELETE FROM public.tournament_felt_supply_acknowledgements`);
    bonus(true);
    expect(() => sql(PAID_MIG)).toThrow(/is not the pinned text/);
  });
});

describe('a freed promo never holds a busted seat', () => {
  const U = player(1);
  /** He busted at the cash table and is also seated in the event. */
  const leave = (setup: string) =>
    sql(`BEGIN;
      INSERT INTO public.table_seats(table_id,user_id,seat_number,stack,joined_at) VALUES ('${OTHER_TABLE}','${U}',2,0,now());
      ${setup}
      UPDATE public.table_seats SET left_at=now() WHERE table_id='${OTHER_TABLE}' AND user_id='${U}';
      SET CONSTRAINTS ALL IMMEDIATE;
      ROLLBACK;`);
  const principal = (state: string) => `
    INSERT INTO public.ca_promo_play_through_grants VALUES ('${GRANT}','${CLUB}','${U}',NULL,'${state}');
    INSERT INTO public.ca_promo_principal_custody VALUES ('${GRANT}','table_stack','${OTHER_TABLE}',5.21);`;
  const winnings = (override: string) => `
    INSERT INTO public.ca_promo_profit_custody VALUES ('${GRANT}','${CLUB}','${U}','table_stack','${OTHER_TABLE}',3);
    INSERT INTO public.ca_promo_profit_gates VALUES ('${GRANT}',NULL);${override}`;
  const OVERRIDE = `INSERT INTO public.ca_promo_profit_overrides VALUES ('${GRANT}');`;
  const REFUSED = /promo_position_left_behind_by_seat_move/;

  it('the defect: a met grant waiting for the sweep held the chair', () => {
    expect(() => leave(principal('met_pending'))).toThrow(REFUSED);
  });

  it('frees the chair, and still refuses a move that leaves a locked position', () => {
    sql(PROMO_MIG);
    leave(principal('met_pending'));
    leave(winnings(OVERRIDE));
    expect(() => leave(principal('locked'))).toThrow(REFUSED);
    expect(() => leave(principal('expired_pending'))).toThrow(REFUSED);
    expect(() => leave(winnings(''))).toThrow(REFUSED);
    expect(() =>
      leave(
        `INSERT INTO public.ca_promo_integrity_custody VALUES ('${GRANT}','${CLUB}','${U}','table_stack','${OTHER_TABLE}',1);`
      )
    ).toThrow(REFUSED);
    expect(() => sql(PROMO_MIG)).toThrow(/is not the pinned text/);
  });
});
