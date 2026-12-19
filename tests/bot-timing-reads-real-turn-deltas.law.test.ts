/**
 * THE BOT-TIMING DETECTOR READS REAL TURN DELTAS AND NEVER FAILS SILENTLY (2026-12-18).
 *
 * detect_bot_timing_v1 partitioned lag(ts) by user_id inside each single hand,
 * dropping every single-action hand and measuring all other seats' random think
 * times between a player's preflop and postflop actions, while returning 0 rows
 * (hands_scanned: 0) whenever nobody passed HAVING.
 *
 * Runs the shipped migration on a real scratch PostgreSQL against hands in the
 * engine's exact actions shape. The first test installs the OLD body and proves
 * it is blind to 220 hands of a 240ms +/- 10ms bot playing against jittered
 * opponents; after the migration, both v2 and v1 catch the bot, leave normal
 * humans/horses unflagged, report hands_scanned on clean windows, and fail
 * loudly when timestamps vanish.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from './helpers/scratchPostgres';

const MIGRATIONS = resolve(__dirname, '../supabase/migrations');
const read = (suffix: string) => {
  const file = readdirSync(MIGRATIONS).find((f) => f.endsWith(suffix));
  if (!file) throw new Error(`migration ${suffix} not found`);
  return readFileSync(join(MIGRATIONS, file), 'utf8');
};
const OLD = read('_wave2_anticheat_rpcs_stat_index_spills_crons_overlay.sql');
const NEW = read('_bot_timing_detector_reads_real_turn_deltas.sql');
const oldFunction = OLD.slice(
  OLD.indexOf('CREATE OR REPLACE FUNCTION public.detect_bot_timing_v1('),
  OLD.indexOf('CREATE OR REPLACE FUNCTION public.fn_ca_completed_without_a_champion(')
);

const PG_BIN = [
  process.env.PG_BIN,
  '/opt/homebrew/opt/postgresql@17/bin',
  '/opt/homebrew/bin',
  '/usr/lib/postgresql/18/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
  '/usr/bin',
].find((dir) => dir && ['initdb', 'pg_ctl', 'psql'].every((n) => existsSync(`${dir}/${n}`)));
const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
for (const k of Object.keys(env)) if (k.startsWith('PG')) delete env[k];

let scratch = '';
let socketDir = '';
let started = false;

function run(sql: string) {
  return spawnSync(
    `${PG_BIN}/psql`,
    [
      ...['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', socketDir],
      ...['-p', SCRATCH_POSTGRES_PORT, '-U', 'postgres', '-d', 'postgres'],
    ],
    { input: sql, encoding: 'utf8', env }
  );
}
function psql(sql: string) {
  const r = run(sql);
  if (r.status !== 0) throw new Error(`psql failed (${r.status}): ${r.stderr}\n${r.stdout}`);
  return r.stdout.trim();
}

const BOT = '00000000-0000-0000-0000-0000000000b1';
const HUMAN = '00000000-0000-0000-0000-0000000000a1';
const HORSE = '00000000-0000-0000-0000-0000000000c1';

interface ActionEvent {
  seat: number;
  stage: string;
  action: string;
  amount: number;
  origin?: string;
  dead?: boolean;
  historyEvent?: string;
  userId: string;
  timestamp: number;
}

const lit = (v: unknown) => `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`;

/**
 * Generates realistic multi-street hands in the engine's exact actions shape:
 * - HUMAN posts sb (forced), HORSE posts bb + ante (forced) at t0
 * - BOT acts in 240ms +/- 10ms every turn (preflop raise, flop bet)
 * - HUMAN and HORSE act with realistic human variance (1,200ms .. 9,500ms)
 * - Street transition (preflop -> flop) includes a variable 1,500..4,000ms deal gap
 */
function buildBotAndHumanHandsSql(handCount: number): string {
  const values: string[] = [];
  const baseTs = 1797640000000;
  for (let i = 0; i < handCount; i++) {
    let t = baseTs + i * 60_000;
    const botJitter1 = (i % 5) * 5 - 10; // -10, -5, 0, +5, +10 ms => std ~ 7.07 ms
    const botJitter2 = ((i + 2) % 5) * 5 - 10;
    const humanThink1 = 1500 + ((i * 1733) % 7500); // 1500..9000 ms => std ~ 2165 ms
    const horseThink1 = 1400 + ((i * 2903) % 6800); // 1400..8200 ms => std ~ 1960 ms
    const streetDealGap = 1800 + ((i * 997) % 1500);
    const horseThink2 = 1600 + ((i * 3571) % 7200);

    const actions: ActionEvent[] = [
      {
        seat: 1,
        stage: 'preflop',
        action: 'sb',
        amount: 1,
        origin: 'forced',
        dead: false,
        userId: HUMAN,
        timestamp: t,
      },
      {
        seat: 2,
        stage: 'preflop',
        action: 'bb',
        amount: 2,
        origin: 'forced',
        dead: false,
        userId: HORSE,
        timestamp: t,
      },
      {
        seat: 2,
        stage: 'preflop',
        action: 'ante',
        amount: 2,
        origin: 'forced',
        dead: true,
        userId: HORSE,
        timestamp: t,
      },
    ];
    // BOT acts first preflop (UTG/BTN): 240 + botJitter1 ms after forced posts
    t += 240 + botJitter1;
    actions.push({
      seat: 3,
      stage: 'preflop',
      action: 'raise',
      amount: 6,
      origin: 'player',
      userId: BOT,
      timestamp: t,
    });
    // HUMAN folds after variable human think time
    t += humanThink1;
    actions.push({
      seat: 1,
      stage: 'preflop',
      action: 'fold',
      amount: 0,
      origin: 'player',
      userId: HUMAN,
      timestamp: t,
    });
    // HORSE calls after variable horse think time
    t += horseThink1;
    actions.push({
      seat: 2,
      stage: 'preflop',
      action: 'call',
      amount: 4,
      origin: 'horse_policy',
      userId: HORSE,
      timestamp: t,
    });
    // Flop dealt (street transition gap; first flop action has stage != prev_stage)
    t += streetDealGap;
    t += horseThink2;
    actions.push({
      seat: 2,
      stage: 'flop',
      action: 'check',
      amount: 0,
      origin: 'horse_policy',
      userId: HORSE,
      timestamp: t,
    });
    // BOT bets flop: 240 + botJitter2 ms after HORSE's check on the SAME street
    t += 240 + botJitter2;
    actions.push({
      seat: 3,
      stage: 'flop',
      action: 'bet',
      amount: 8,
      origin: 'player',
      userId: BOT,
      timestamp: t,
    });
    // HORSE folds after variable think time, followed by uncalled bet return
    t += 1300 + ((i * 2207) % 6400);
    actions.push({
      seat: 2,
      stage: 'flop',
      action: 'fold',
      amount: 0,
      origin: 'horse_policy',
      userId: HORSE,
      timestamp: t,
    });
    t += 5;
    actions.push({
      seat: 3,
      stage: 'flop',
      action: 'return',
      amount: 8,
      historyEvent: 'uncalled_bet_returned',
      userId: BOT,
      timestamp: t,
    });

    values.push(`(now() - interval '${handCount - i} minutes', now(), ${lit(actions)})`);
  }
  return `INSERT INTO public.hand_history (created_at, ended_at, actions) VALUES ${values.join(',\n')};`;
}

const scanV2 = (args = "now() - interval '24 hours', now(), 20000") =>
  JSON.parse(psql(`SELECT public.detect_bot_timing_v2(${args});`));

beforeAll(() => {
  if (!PG_BIN) throw new Error('PostgreSQL binaries are required for this law');
  scratch = mkdtempSync(join(tmpdir(), 'ca-bot-timing-'));
  socketDir = scratchPostgresSocket();
  const data = join(scratch, 'd');
  const log = join(scratch, 'pg.log');
  execFileSync(`${PG_BIN}/initdb`, ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale'], {
    env,
    stdio: 'pipe',
  });
  showServerLogWhenStartFails(log, () =>
    execFileSync(
      `${PG_BIN}/pg_ctl`,
      ['-D', data, '-l', log, '-o', scratchPostgresListenOptions(socketDir), '-w', 'start'],
      { env, stdio: 'pipe' }
    )
  );
  started = true;
  psql(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
    CREATE SCHEMA smarter_private;
    CREATE TABLE public.profiles (id uuid PRIMARY KEY, is_horse boolean);
    INSERT INTO public.profiles VALUES
      ('${BOT}', false), ('${HUMAN}', false), ('${HORSE}', true);
    CREATE TABLE public.hand_history (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      created_at timestamptz NOT NULL,
      ended_at timestamptz,
      actions jsonb
    );
    CREATE INDEX ON public.hand_history (created_at DESC, id DESC);
    ${oldFunction}`);
});

afterAll(() => {
  if (started) {
    spawnSync(`${PG_BIN}/pg_ctl`, ['-D', join(scratch, 'd'), '-m', 'immediate', 'stop'], { env });
  }
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  if (socketDir) rmSync(socketDir, { recursive: true, force: true });
});

describe('the bot-timing detector reads real turn deltas and never fails silently', () => {
  it('the retired v1 body is blind to 120 hands of a 240ms +/- 10ms bot; the shipped migration catches it through both v2 and v1', () => {
    const v1Query = `SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]'::jsonb)
                       FROM public.detect_bot_timing_v1(now() - interval '24 hours', now(), 20000) r;`;
    psql(buildBotAndHumanHandsSql(120));

    // Retired v1 partitioned lag(ts) by user_id across other players' random think times,
    // inflating the bot's intra-hand delta stddev well above 150ms and returning [] (hands_scanned lost).
    expect(JSON.parse(psql(v1Query))).toEqual([]);

    // Install the shipped migration.
    psql(NEW);

    const v2 = scanV2();
    expect(v2.hands_scanned).toBe(120);
    expect(v2.playable_hands).toBe(120);
    // Per hand on same street: BOT preflop raise (1), HUMAN preflop fold (1), HORSE preflop call (1),
    // BOT flop bet after HORSE check (1), HORSE flop fold (1) = 5 voluntary same-street turn deltas/hand = 600.
    // Forced blinds/antes, street-transition first flop check, and uncalled_bet_returned are excluded.
    expect(v2.decisions_sampled).toBe(600);
    expect(v2.users_evaluated).toBe(3);
    expect(v2.suspects).toHaveLength(1);
    expect(v2.suspects[0]).toMatchObject({
      user_id: BOT,
      is_horse: false,
      sample_count: 240,
    });
    expect(Number(v2.suspects[0].mean_ms)).toBeGreaterThanOrEqual(235);
    expect(Number(v2.suspects[0].mean_ms)).toBeLessThanOrEqual(245);
    expect(Number(v2.suspects[0].std_ms)).toBeLessThan(15);

    // Backward-compatible v1 wrapper returns the exact same suspect + hands_scanned.
    const v1Rows = JSON.parse(psql(v1Query));
    expect(v1Rows).toHaveLength(1);
    expect(v1Rows[0]).toMatchObject({
      user_id: BOT,
      sample_count: 240,
      hands_scanned: 120,
    });
  });

  describe('after migration installation', () => {
    beforeEach(() => {
      psql('TRUNCATE public.hand_history;');
    });

    it('reports hands_scanned and decisions_sampled on a clean window with zero bots (including through v1)', () => {
      psql(buildBotAndHumanHandsSql(80));
      // Remove the bot's actions so only jittered HUMAN and HORSE remain.
      psql(`UPDATE public.hand_history
               SET actions = (
                 SELECT jsonb_agg(e)
                   FROM jsonb_array_elements(actions) e
                  WHERE e->>'userId' <> '${BOT}'
               );`);
      const v2 = scanV2();
      expect(v2).toMatchObject({
        hands_scanned: 80,
        playable_hands: 80,
        suspects: [],
      });
      expect(v2.decisions_sampled).toBeGreaterThanOrEqual(240);

      const v1Rows = JSON.parse(
        psql(`SELECT jsonb_agg(to_jsonb(r))
                FROM public.detect_bot_timing_v1(now() - interval '24 hours', now(), 20000) r;`)
      );
      expect(v1Rows).toEqual([
        {
          user_id: null,
          sample_count: 0,
          mean_ms: 0,
          std_ms: 0,
          hands_scanned: 80,
        },
      ]);
    });

    it('evaluates horses identically to humans and flags a robotic horse without filtering by identity', () => {
      // Swap BOT and HORSE userIds so the horse account exhibits 240ms +/- 10ms robotic timing.
      psql(buildBotAndHumanHandsSql(60));
      psql(`UPDATE public.hand_history
               SET actions = replace(
                 replace(
                   replace(actions::text, '${BOT}', '00000000-0000-0000-0000-00000000ffff'),
                   '${HORSE}', '${BOT}'
                 ),
                 '00000000-0000-0000-0000-00000000ffff', '${HORSE}'
               )::jsonb;`);
      const v2 = scanV2();
      expect(v2.suspects).toHaveLength(1);
      expect(v2.suspects[0]).toMatchObject({
        user_id: HORSE,
        is_horse: true,
        sample_count: 120,
      });
    });

    it('fails loudly when playable hands carry no readable turn timestamps instead of reporting clean', () => {
      psql(buildBotAndHumanHandsSql(10));
      psql(`UPDATE public.hand_history
               SET actions = (
                 SELECT jsonb_agg(e - 'timestamp')
                   FROM jsonb_array_elements(actions) e
               );`);
      const blindV2 = run(`SELECT public.detect_bot_timing_v2(now() - interval '24 hours');`);
      expect(blindV2.status).not.toBe(0);
      expect(blindV2.stderr).toContain('bot-timing scan is blind');

      const blindV1 = run(
        `SELECT * FROM public.detect_bot_timing_v1(now() - interval '24 hours');`
      );
      expect(blindV1.status).not.toBe(0);
      expect(blindV1.stderr).toContain('bot-timing scan is blind');
    });

    it('grants EXECUTE to service_role only and performs zero table writes', () => {
      expect(
        psql(`SELECT count(*)
                FROM unnest(ARRAY['public.detect_bot_timing_v1(timestamptz,timestamptz,integer)',
                                  'public.detect_bot_timing_v2(timestamptz,timestamptz,integer)']) f,
                     unnest(ARRAY['anon','authenticated','service_role']) r
               WHERE has_function_privilege(r, f, 'EXECUTE') <> (r = 'service_role');`)
      ).toBe('0');

      const body = NEW.slice(NEW.indexOf('\nBEGIN;')).replace(/--[^\n]*/g, '');
      const written = [
        ...body.matchAll(/\b(?:INSERT INTO|UPDATE|DELETE FROM)\s+([a-z_]+\.[a-z_]+)/gi),
      ].map((m) => m[1]);
      expect(written).toEqual([]);
    });
  });
});
