import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';

const migration = resolve(
  __dirname,
  '../../supabase/migrations/20261216160236_scope_mtt_artwork_to_tournament_and_schedule.sql'
);
const script = resolve(__dirname, '../sql/mtt-artwork.psql');

it('uses the engine schedule format allowlist without admitting fixed boards', () => {
  const source = readFileSync(
    resolve(__dirname, '../../server/src/tournament/tournamentEntryCapacity.ts'),
    'utf8'
  );
  const engine = source.split('const MTT_TYPES = new Set([')[1].split(']);')[0];
  const sql = readFileSync(migration, 'utf8')
    .split('CREATE FUNCTION smarter_private.mtt_schedule_artwork_allowed')[1]
    .split(' IN (')[1]
    .split(')')[0];
  const labels = (raw: string) => [...raw.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
  expect(labels(sql)).toEqual(labels(engine));
});

it('installs the exact migration and proves financial isolation, permissions, version rollback and lifecycle locks', () => {
  const bin = [
    process.env.PG_BIN,
    process.env.PG17_BINDIR,
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => dir && ['initdb', 'pg_ctl', 'psql'].every((file) => existsSync(join(dir, file))));
  if (!bin) throw new Error('PostgreSQL is required to test MTT artwork.');
  const socket = scratchPostgresSocket();
  const data = join(socket, 'data');
  const log = join(socket, 'postgres.log');
  const env = {
    ...process.env,
    PGHOST: socket,
    PGPORT: SCRATCH_POSTGRES_PORT,
    PGHOSTADDR: '',
    PGSERVICE: undefined,
    PGDATABASE: 'postgres',
    PGUSER: 'mtt_test',
    PGOPTIONS: '-c plpgsql.check_asserts=on',
  };
  const run = (cmd: string, args: string[]) => {
    const asRoot = process.getuid?.() === 0 && cmd !== 'psql';
    return execFileSync(
      asRoot ? 'runuser' : join(bin, cmd),
      asRoot ? ['-u', 'nobody', '--', join(bin, cmd), ...args] : args,
      { cwd: socket, env, encoding: 'utf8', stdio: 'pipe' }
    );
  };
  let started = false;
  try {
    run('initdb', ['-D', data, '-U', 'mtt_test', '-E', 'UTF8', '--no-locale', '-A', 'trust']);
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
    const options = ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];
    run('psql', [...options, '-f', script]);
    run('psql', [...options, '-f', resolve(__dirname, '../sql/mtt-branding-policy.psql')]);
    run('psql', [...options, '-f', resolve(__dirname, '../sql/mtt-week.psql')]);
    // Reuse this isolated cluster and the actual receipt adapters for the
    // administrative controls. The finance and commerce dependencies are inert.
    const load = (name: string) =>
      readFileSync(resolve(__dirname, '../../supabase/migrations', name), 'utf8');
    const routine = (file: string, name: string, delimiter = '$function$') => {
      const sql = load(file);
      const start = sql.indexOf('CREATE OR REPLACE FUNCTION public.' + name + '(');
      const end = sql.indexOf(delimiter + ';', start);
      if (start < 0 || end < 0) throw new Error('Missing authority ' + name);
      return sql.slice(start, end + delimiter.length + 1);
    };
    const authority = '20261002152925_club_retirement_safe_unwind.sql';
    const operators = resolve(
      __dirname,
      '../../supabase/migrations/20261216193129_restrict_tournament_operator_actions_and_record_administrati.sql'
    );
    run('psql', [...options, '-f', resolve(__dirname, '../sql/mtt-operator-fixture.psql')]);
    run('psql', [
      ...options,
      '-c',
      [
        routine('20260827_snapshot_game_creation_access_functions.sql', 'fn_club_union_context'),
        routine('20260831235996_co_owner_counts_as_club_staff.sql', 'fn_club_is_staff', '$$'),
        routine(authority, 'fn_can_create_games'),
        routine(authority, 'fn_can_manage_tournament_schedule'),
        routine('20260827153108_owner_start_tournament_early.sql', 'fn_owner_start_tournament_now'),
        routine(
          '20260909165629_satellite_settlement_has_one_atomic_authority.sql',
          'fn_admin_remove_tournament_player',
          '$admin_remove_wrapper$'
        ),
        'REVOKE ALL ON FUNCTION public.fn_admin_remove_tournament_player(uuid,uuid) FROM PUBLIC,anon,authenticated;',
        'GRANT EXECUTE ON FUNCTION public.fn_admin_remove_tournament_player(uuid,uuid) TO service_role;',
        load('20261101031811_tournament_creates_retain_their_original_request.sql')
          .split('CREATE FUNCTION public.fn_create_tournament_request(')[1]
          .split('REVOKE ALL ON FUNCTION public.fn_create_tournament_request')[0]
          .replace(/^/, 'CREATE FUNCTION public.fn_create_tournament_request('),
        load('20261101021323_schedule_creates_keep_their_request_receipt.sql')
          .split('END $pre$;')[1]
          .split('DO $post$')[0],
      ].join('\n'),
    ]);
    run('psql', [...options, '-f', operators]);
    run('psql', [...options, '-f', resolve(__dirname, '../sql/mtt-operators.psql')]);
    // Run the installed pre-safety stage writers against isolated rows. No
    // production capability flag or registry is present in this database.
    const stageRoutine = (file: string, name: string) => {
      const sql = load(file);
      const start = sql.indexOf('CREATE FUNCTION public.' + name + '(');
      const end = sql.indexOf('$fn$;', start);
      if (start < 0 || end < 0) throw new Error('Missing stage authority ' + name);
      return sql.slice(start, end + '$fn$;'.length);
    };
    run('psql', [
      ...options,
      '-c',
      [
        stageRoutine(
          '20260924043239_multi_day_stage_transitions_are_lease_fenced.sql',
          'fn_seal_tournament_stage_plan'
        ),
        stageRoutine(
          '20260924063656_multi_day_stage_view_and_operator_doors.sql',
          'fn_operator_seal_stage_plan'
        ),
        stageRoutine(
          '20261101034459_staged_tournament_creation_seals_its_plan_atomically.sql',
          'fn_create_staged_tournament_request'
        ),
      ].join('\n'),
    ]);
    run('psql', [...options, '-f', resolve(__dirname, '../sql/mtt-private-stages.psql')]);
    const festivals = resolve(
      __dirname,
      '../../supabase/migrations/20261216194019_manage_scoped_public_mtt_festivals.sql'
    );
    run('psql', [...options, '-f', festivals]);
    run('psql', [...options, '-f', resolve(__dirname, '../sql/mtt-festivals.psql')]);
    const sources = [
      festivals,
      operators,
      resolve(
        __dirname,
        '../../supabase/migrations/20261216175850_duplicate_reviewed_mtt_weekly_schedules_as_paused_copies.sql'
      ),
      resolve(
        __dirname,
        '../../supabase/migrations/20261216175525_lock_scoped_mtt_branding_defaults.sql'
      ),
      migration,
      resolve(
        __dirname,
        '../../supabase/migrations/20261216174519_scoped_mtt_private_entry_access.sql'
      ),
    ];
    const proofs = [
      ...sources
        .map((path) => readFileSync(path, 'utf8'))
        .join('\n')
        .matchAll(/^-- @live-proof: (.+)$/gm),
    ];
    expect(proofs.length).toBeGreaterThan(0);
    for (const [, proof] of proofs)
      expect(run('psql', [...options, '-c', 'SELECT ' + proof]).trim()).toBe('t');
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop']);
    rmSync(socket, { recursive: true, force: true });
  }
}, 60000);
