import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';

/**
 * The three member gates the VIP document settles, decided by the database
 * (2026-12-23): 25 notes free, hands older than 7 days keep their results and
 * lose only the action log, and headline stats stay free.
 *
 * Runs the real migrations over production's own bodies on a private PostgreSQL
 * server and reads as the browser role would, before and after.
 */
const ROOT = resolve(__dirname, '../..');
const FIXTURES = 'tests/sql/member-gates';
const migration = (version: string) => {
  const name = readdirSync(resolve(ROOT, 'supabase/migrations')).find((f) => f.startsWith(version));
  if (!name) throw new Error(`migration ${version} is missing`);
  return resolve(ROOT, 'supabase/migrations', name);
};
const NOTES = migration('20261223151946');
const ANONYMOUS = migration('20261224034941');
const HANDS = migration('20261223152459');
const STATS = migration('20261223153114');

const bin = [
  '/opt/homebrew/opt/postgresql@17/bin',
  '/opt/homebrew/bin',
  '/usr/lib/postgresql/18/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
  '/usr/bin',
].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));

const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
const serverUser = 'nobody';
let scratch = '';
let socket = '';
let started = false;
let env: NodeJS.ProcessEnv = {};

const run = (cmd: string, args: string[]) => {
  const dropRoot = asRoot && cmd !== 'psql';
  const out = spawnSync(
    dropRoot ? 'runuser' : `${bin}/${cmd}`,
    dropRoot ? ['-u', serverUser, '--', `${bin}/${cmd}`, ...args] : args,
    {
      cwd: scratch,
      env,
      encoding: 'utf8',
      stdio: ['ignore', cmd === 'pg_ctl' ? 'ignore' : 'pipe', 'pipe'],
    }
  );
  if (out.status !== 0) throw new Error(`${cmd} failed: ${out.stderr || out.error}`);
  return (out.stdout ?? '').trim();
};
const file = (path: string) =>
  run('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-f', resolve(ROOT, path)]);
const sql = (text: string) => run('psql', ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-c', text]);
/** One statement as PostgREST would run it for a signed-in browser. */
const as = (user: string, text: string) =>
  sql(
    `SET request.jwt.claims = '{"role":"authenticated","sub":"${user}"}'; SET ROLE authenticated; ${text}`
  );

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const FREE = id(1);
const MEMBER = id(2);
const UNKNOWN = id(3);
const CLUB = id(50);
const TABLE = id(60);
const ANON_TABLE = id(61);
const OLD = id(101);
const RECENT = id(102);
const NO_RECORD = id(103);
const FLAGGED = id(104);
const OLD_ANON = id(105);
const before: Record<string, string> = {};

const hand = (hid: string, n: number, days: number, table = TABLE) => `
  INSERT INTO public.hand_history (id, hand_number, created_at, table_id, pot_size, rake_amount,
    bbj_amount, players, actions, winners, community_cards)
  VALUES ('${hid}', ${n}, now() - interval '${days} days', '${table}', 40, 2, 1,
    '[{"seat":1,"userId":"${FREE}"},{"seat":2,"userId":"${MEMBER}"},{"seat":3,"userId":"${UNKNOWN}"}]',
    '[{"seat":1,"action":"raise","amount":20}]', '[{"userId":"${FREE}","amount":37}]', '{Ah,Kd,2c}');`;
const facts = (hid: string, users = [FREE, MEMBER, UNKNOWN]) =>
  users
    .map(
      (u, i) => `INSERT INTO public.ca_hand_facts (hand_id, user_id, club_id, played_at, invested,
        returned, net, three_bet_opportunity, three_bet, aggressive_actions_flop, hero_in_position)
      VALUES ('${hid}', '${u}', '${CLUB}', now(), 20, ${i ? 0 : 37}, ${i ? -20 : 17}, true, true, 3, true);`
    )
    .join('');

beforeAll(() => {
  if (!bin) throw new Error('PostgreSQL binaries are required for the member gate proof');
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  scratch = mkdtempSync(resolve(cache, 'member-gates-'));
  if (asRoot) chmodSync(scratch, 0o777);
  socket = scratchPostgresSocket();
  env = {
    ...process.env,
    LC_ALL: process.env.LC_ALL || 'C',
    PGHOST: socket,
    PGPORT: SCRATCH_POSTGRES_PORT,
    PGDATABASE: 'postgres',
    PGUSER: asRoot ? serverUser : process.env.USER || 'runner',
    PGSSLMODE: 'disable',
  };
  delete env.PGSERVICE;
  delete env.PGSERVICEFILE;
  const data = resolve(scratch, 'data');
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
  file(`${FIXTURES}/fixture.sql`);
  file(`${FIXTURES}/production.sql`);
  sql(`INSERT INTO public.profiles SELECT ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
         FROM generate_series(1, 3) n UNION ALL SELECT gen_random_uuid() FROM generate_series(1, 5);
       INSERT INTO public.fixture_entitlement VALUES ('${FREE}', false), ('${MEMBER}', true);
       INSERT INTO public.clubs VALUES ('${CLUB}', 'chips', 'active');
       INSERT INTO public.tables VALUES ('${TABLE}', '${CLUB}', false), ('${ANON_TABLE}', '${CLUB}', true);
       INSERT INTO public.player_notes (user_id, target_user_id, notes)
         SELECT '${FREE}', gen_random_uuid(), 'n' || g FROM generate_series(1, 24) g;
       INSERT INTO public.player_notes (user_id, target_user_id, notes)
         SELECT '${MEMBER}', gen_random_uuid(), 'n' || g FROM generate_series(1, 30) g;
       INSERT INTO public.player_notes (user_id, target_user_id, notes)
         SELECT '${UNKNOWN}', gen_random_uuid(), 'n' || g FROM generate_series(1, 30) g;
       ${hand(OLD, 1, 8)} ${facts(OLD)}
       ${hand(RECENT, 2, 6)} ${facts(RECENT)}
       ${hand(NO_RECORD, 3, 8)} ${facts(NO_RECORD, [FREE, MEMBER])}
       ${hand(FLAGGED, 4, 30)} ${facts(FLAGGED)}
       ${hand(OLD_ANON, 5, 9, ANON_TABLE)} ${facts(OLD_ANON)}`);
  before.log = as(FREE, `SELECT actions FROM public.hand_history_for_viewer WHERE id = '${OLD}'`);
  before.table = as(FREE, `SELECT actions FROM public.hand_history WHERE id = '${OLD}'`);
  before.anon = as(
    FREE,
    `SELECT hand->'players' FROM public.ca_own_hand_history_separated_by_club('${CLUB}', '${ANON_TABLE}', 50, 0, 'cash')`
  );
  before.opportunities = as(FREE, `SELECT public.ca_player_cash_opportunity_stats('${FREE}')`);
  file(NOTES);
  file(ANONYMOUS);
  file(HANDS);
  // The overview bodies read a dozen tables this fixture does not have, so the
  // install probe that calls them is left to the release gate, which runs it.
  const stats = readFileSync(STATS, 'utf8').replace(/DO \$probe\$[\s\S]*?END \$probe\$;/, '');
  const trimmed = resolve(scratch, 'stats.sql');
  writeFileSync(trimmed, `SET check_function_bodies = off;\n${stats}`);
  file(trimmed);
}, 120_000);

afterAll(() => {
  if (started) {
    try {
      run('pg_ctl', ['-D', resolve(scratch, 'data'), '-m', 'immediate', 'stop']);
    } catch {
      // best-effort shutdown
    }
  }
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  if (socket) rmSync(socket, { recursive: true, force: true });
});

const held = (user: string) => as(user, 'SELECT count(*) FROM public.player_notes');
const addNote = (user: string) =>
  as(
    user,
    `INSERT INTO public.player_notes (user_id, target_user_id, notes) VALUES ('${user}', gen_random_uuid(), 'new')`
  );

describe('player notes: 25 free, unlimited for members', () => {
  it('takes the 25th note and refuses the 26th by name', () => {
    addNote(FREE);
    expect(held(FREE)).toBe('25');
    expect(() => addNote(FREE)).toThrow(/PLAYER_NOTES_LIMIT[\s\S]*"free": 25/);
    expect(held(FREE)).toBe('25');
  });

  it('a full player still reads, edits, upserts and deletes', () => {
    const target = as(FREE, 'SELECT target_user_id FROM public.player_notes ORDER BY id LIMIT 1');
    as(FREE, `UPDATE public.player_notes SET notes = 'edited' WHERE target_user_id = '${target}'`);
    as(
      FREE,
      `INSERT INTO public.player_notes (user_id, target_user_id, notes) VALUES ('${FREE}', '${target}', 'again')
         ON CONFLICT (user_id, target_user_id) DO UPDATE SET notes = EXCLUDED.notes`
    );
    expect(
      as(FREE, `SELECT notes FROM public.player_notes WHERE target_user_id = '${target}'`)
    ).toBe('again');
    as(FREE, `DELETE FROM public.player_notes WHERE target_user_id = '${target}'`);
    addNote(FREE);
    expect(held(FREE)).toBe('25');
  });

  it('a member, and a player whose standing is unknown, are not limited', () => {
    addNote(MEMBER);
    addNote(UNKNOWN);
    expect(held(MEMBER)).toBe('31');
    expect(held(UNKNOWN)).toBe('31');
  });

  it('a member who lapses keeps every note and can still read and edit them', () => {
    sql(`UPDATE public.fixture_entitlement SET included = false WHERE user_id = '${MEMBER}'`);
    expect(held(MEMBER)).toBe('31');
    as(MEMBER, `UPDATE public.player_notes SET notes = 'kept'`);
    expect(() => addNote(MEMBER)).toThrow(/PLAYER_NOTES_LIMIT/);
    sql(`UPDATE public.fixture_entitlement SET included = true WHERE user_id = '${MEMBER}'`);
  });
});

const LOCKED = '"locked": "full_hand_history"';
const read = (user: string, column: string, hid: string) =>
  as(user, `SELECT ${column} FROM public.hand_history_for_viewer WHERE id = '${hid}'`);

describe('hand history: past 7 days the log is for members, the results are for everyone', () => {
  it('was open to everybody at any age before', () => {
    expect(before.log).toContain('raise');
    expect(before.table).toContain('raise');
  });

  it('withholds only the action log of an old hand', () => {
    expect(read(FREE, 'actions', OLD)).toContain(LOCKED);
    expect(read(FREE, 'actions', OLD)).not.toContain('raise');
    expect(
      read(
        FREE,
        `concat_ws('|', pot_size, rake_amount, bbj_amount, winners->0->>'amount', array_length(community_cards, 1))`,
        OLD
      )
    ).toBe('40.00|2.00|1.00|37|3');
    expect(as(FREE, 'SELECT count(*) FROM public.hand_history_for_viewer')).toBe('5');
  });

  it('sends every seat its own money when it withholds the log', () => {
    expect(JSON.parse(read(FREE, 'actions', OLD)).settled).toEqual({
      [FREE]: { invested: 20, returned: 37, net: 17 },
      [MEMBER]: { invested: 20, returned: 0, net: -20 },
      [UNKNOWN]: { invested: 20, returned: 0, net: -20 },
    });
  });

  it('leaves the log open when a seat has no settlement record', () => {
    expect(read(FREE, 'actions', NO_RECORD)).toContain('raise');
  });

  it('is open inside 7 days, for a member, and when the standing is unknown', () => {
    expect(read(FREE, 'actions', RECENT)).toContain('raise');
    expect(read(MEMBER, 'actions', OLD)).toContain('raise');
    expect(read(UNKNOWN, 'actions', OLD)).toContain('raise');
  });

  it('opens an old hand in full once the player flags it', () => {
    expect(read(FREE, 'actions', FLAGGED)).toContain(LOCKED);
    as(FREE, `SELECT public.fn_ca_flag_hand('${FLAGGED}', 'the pot looks wrong')`);
    expect(read(FREE, 'actions', FLAGGED)).toContain('raise');
  });

  it('gives the same answer through every reader a browser can call', () => {
    const readers = [
      `SELECT actions FROM public.ca_table_review_hands('${TABLE}', ARRAY['${OLD}']::uuid[])`,
      `SELECT hand->'actions' FROM public.ca_own_hand_history_by_club('${CLUB}') WHERE hand->>'id' = '${OLD}'`,
      `SELECT hand->'actions' FROM public.ca_own_hand_history_separated_by_club('${CLUB}', NULL, 50, 0, 'cash') WHERE hand->>'id' = '${OLD}'`,
    ];
    for (const reader of readers) {
      expect(as(FREE, reader), reader).toContain(LOCKED);
      expect(as(MEMBER, reader), reader).toContain('raise');
    }
    expect(() => as(FREE, 'SELECT actions FROM public.hand_history')).toThrow(/permission denied/);
    expect(as(FREE, 'SELECT count(id) FROM public.hand_history')).toBe('5');
  });

  it('tells nothing about a hand the caller neither played nor watched', () => {
    const stranger = id(9);
    expect(as(stranger, `SELECT public.fn_ca_hand_receipt('${OLD}', '[]') IS NULL`)).toBe('t');
  });

  it('will not cut a clip of a locked hand', () => {
    const clip = (user: string, hid: string) =>
      as(user, `SELECT state FROM public.fn_hand_clip_request('${hid}')`);
    expect(() => clip(FREE, OLD)).toThrow(/FULL_HAND_HISTORY_REQUIRED/);
    expect(clip(FREE, RECENT)).toBe('queued');
    expect(clip(MEMBER, OLD)).toBe('queued');
  });

  it('names no other seat of an anonymous hand in the club archive', () => {
    expect(before.anon).toContain(MEMBER);
    const after = as(
      FREE,
      `SELECT hand FROM public.ca_own_hand_history_separated_by_club('${CLUB}', '${ANON_TABLE}', 50, 0, 'cash')`
    );
    expect(after).not.toContain(MEMBER);
    expect(after).toContain(FREE);
    expect(after).toContain('"net": 17');
  });
});

describe('advanced stats: headline and money for everyone, the rest for members', () => {
  const payload = `'{"overall":{"total_profit":17,"vpip":0.4,"three_bet_percent":0.1,"wtsd":0.3},
    "positions":[{"position":"BTN"}],"stakes":[{"profit":17}],"variants":[{"profit":17}],"sessions":[{"profit_loss":17}],
    "quality":{"cash_money_exact":true,"metric_availability":{"three_bet_percent":true,"hours_played":true}}}'::jsonb`;
  const answer = (user: string) =>
    JSON.parse(
      sql(`SET request.jwt.claims = '{"role":"authenticated","sub":"${user}"}';
           SELECT public.fn_player_stats_for_caller('${user}', ${payload})`)
    );

  it('keeps the headline and every money section', () => {
    const got = answer(FREE);
    expect(got.overall).toMatchObject({ total_profit: 17, vpip: 0.4 });
    expect([got.stakes, got.variants, got.sessions].map((x) => x.length)).toEqual([1, 1, 1]);
    expect(got.quality.cash_money_exact).toBe(true);
    expect(got.quality.metric_availability.hours_played).toBe(true);
  });

  it('withholds positions and play rates and says so', () => {
    const got = answer(FREE);
    expect(got.locked_sections).toEqual(['positions', 'play_rates']);
    expect(got.positions).toEqual([]);
    expect(got.overall).toMatchObject({ three_bet_percent: 0, wtsd: 0 });
    expect(got.quality.metric_availability.three_bet_percent).toBe(false);
  });

  it('changes nothing for a member or an unknown standing', () => {
    for (const user of [MEMBER, UNKNOWN]) {
      expect(answer(user).locked_sections).toBeUndefined();
      expect(answer(user).positions).toHaveLength(1);
    }
  });

  it('withholds the opportunity counts through the call the browser makes', () => {
    expect(JSON.parse(before.opportunities).opportunities.three_bet.opportunities).toBe(5);
    const got = JSON.parse(as(FREE, `SELECT public.ca_player_cash_opportunity_stats('${FREE}')`));
    expect(got.locked_sections).toEqual(['opportunities']);
    expect(got.opportunities.three_bet).toEqual({ opportunities: 0, actions: 0 });
    expect(got.actions_by_street.flop).toEqual({ aggressive: 0, passive: 0 });
    expect(got.coverage.exact_hands).toBe(5);
    const member = JSON.parse(
      as(MEMBER, `SELECT public.ca_player_cash_opportunity_stats('${MEMBER}')`)
    );
    expect(member.opportunities.three_bet.opportunities).toBe(5);
  });

  it('every overview a browser can call answers through the gate', () => {
    const open = sql(`SELECT string_agg(p.proname, ',') FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'ca_player_stats_overview%'
        AND p.prosrc NOT LIKE '%RETURN public.fn_player_stats_for_caller(p_user,%'`);
    expect(open).toBe('');
  });
});
