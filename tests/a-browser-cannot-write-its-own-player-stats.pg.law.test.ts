/**
 * LAW: a browser cannot write its own player_stats (2027-01-02).
 *
 * Leaderboard prizes are read from player_stats, and until this day a signed-in player could insert,
 * change and delete their own rows there. Migration 20270102172146 takes that away. This installs it on
 * real PostgreSQL over the grants and policies production held, and acts as an ordinary signed-in
 * player; it also keeps any later migration from giving the write back.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { definitionIn } from './helpers/newestFunctionText';
import { postgresBin } from './helpers/postgresBin';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from './helpers/scratchPostgres';

const DIR = resolve(__dirname, '../supabase/migrations');
const CLOSE = '20270102172146_the_browser_writes_no_player_stats_row.sql';
const POLICY = '20270102175215_no_row_policy_offers_a_player_a_write_on_player_stats.sql';
const read = (file: string) => readFileSync(join(DIR, file), 'utf8');
const strip = (sql: string) => sql.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--.*$/gm, '');
const MIGRATION = read(CLOSE);

/** A GRANT of a write on player_stats, by name or through the whole schema, to a browser role. */
const givesTheWriteBack = (sql: string) =>
  strip(sql)
    .split(';')
    .some(
      (statement) =>
        /\bGRANT\b[\s\S]*\b(?:INSERT|UPDATE|DELETE|ALL)\b[\s\S]*\bON\b[\s\S]*\bTO\b[\s\S]*\b(?:anon|authenticated|PUBLIC)\b/i.test(
          statement
        ) &&
        /\bON\s+(?:(?:TABLE\s+)?[^;]*?\b(?:public\.)?player_stats\b|ALL\s+TABLES\s+IN\s+SCHEMA\s+[^;]*\bpublic\b)/i.test(
          statement
        ) &&
        !/\bGRANT\s+EXECUTE\b/i.test(statement)
    );

describe('LAW: no later migration gives a browser role a write on player_stats', () => {
  it('knows a grant when it sees one', () => {
    expect(
      givesTheWriteBack('GRANT SELECT, UPDATE ON TABLE public.player_stats TO authenticated;')
    ).toBe(true);
    expect(givesTheWriteBack('GRANT ALL ON ALL TABLES IN SCHEMA public TO anon;')).toBe(true);
    expect(givesTheWriteBack('GRANT SELECT ON public.player_stats TO authenticated;')).toBe(false);
    expect(givesTheWriteBack('GRANT INSERT ON public.player_stats TO service_role;')).toBe(false);
  });

  it('and none does', () => {
    const later = readdirSync(DIR).filter((file) => file.endsWith('.sql') && file > CLOSE);
    expect(later.filter((file) => givesTheWriteBack(read(file)))).toEqual([]);
  });
});

describe('LAW: the app writes no player_stats', () => {
  const src = resolve(__dirname, '../src');
  const writes = /from\(\s*['"]player_stats['"]\s*\)\s*\.(?:insert|update|upsert|delete)\s*\(/;

  it('knows a write when it sees one', () => {
    expect(writes.test("supabase\n  .from('player_stats')\n  .upsert({})")).toBe(true);
    expect(writes.test("supabase.from('player_stats').select('club_id')")).toBe(false);
  });

  it('and no source file does', () => {
    const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((file) =>
      /\.(?:ts|tsx|mjs|js)$/.test(file)
    );
    expect(files.length).toBeGreaterThan(1_000);
    expect(files.filter((file) => writes.test(readFileSync(join(src, file), 'utf8')))).toEqual([]);
  });
});

const PG_BIN = postgresBin();
const PLAYER = '00000000-0000-0000-0000-00000000000a';
const OTHER = '00000000-0000-0000-0000-00000000000b';
const CLUB = '00000000-0000-0000-0000-0000000000c1';
const RAKE = '00000000-0000-0000-0000-0000000000d1';

const rakeWriter = definitionIn(
  read('20261012181905_scoped_club_launch_reset_and_guarded_recovery.sql'),
  'apply_rakeback_player_stats'
);

/** The table, grants and policies read from production on 2027-01-02, and one real server writer. */
const SCHEMA = `
create role anon; create role authenticated; create role service_role bypassrls;
create schema auth; grant usage on schema auth, public to anon, authenticated, service_role;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create table player_stats(id uuid primary key default gen_random_uuid(), user_id uuid not null, club_id uuid,
  hands_played integer default 0, total_winnings numeric not null default 0, total_losses numeric default 0,
  total_rake numeric not null default 0, vpip numeric default 0, pfr numeric default 0, updated_at timestamptz default now(),
  tournaments_played integer default 0, tournaments_won integer default 0, hands_dealt bigint not null default 0,
  sum_big_blind numeric not null default 0, unique(user_id, club_id));
alter table player_stats enable row level security;
grant select, insert, update, delete on player_stats to authenticated;
grant insert, update, delete on player_stats to anon;
grant all on player_stats to service_role;
create policy agent_member_boundary on player_stats for select to authenticated using (user_id = (select auth.uid()));
create policy player_stats_self on player_stats to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create table rake_records(id uuid, created_at timestamptz, is_tournament bool, tournament_id uuid);
create table accounting_tournament_fee_sources(rake_record_id uuid, player_id uuid, club_id uuid, charged_at timestamptz);
create table rakeback_stats_applied(rake_record_id uuid, user_id uuid, hands integer, rake numeric, primary key(rake_record_id, user_id));
create function fn_ca_launch_accounting_cutoff(text, uuid) returns timestamptz language sql as 'select null::timestamptz';
create function fn_ca_launch_accounting_accepts(uuid, timestamptz) returns bool language sql as 'select true';
insert into player_stats(user_id, club_id, hands_played, total_winnings, hands_dealt)
  values ('${PLAYER}', '${CLUB}', 10, 50, 12), ('${OTHER}', '${CLUB}', 3, 7, 3);
`;

const maybeDescribe = PG_BIN ? describe : describe.skip;
maybeDescribe('LAW: an ordinary signed-in player cannot change their own player_stats', () => {
  const asRoot = process.getuid?.() === 0;
  const socket = scratchPostgresSocket();
  const dir = mkdtempSync(join(tmpdir(), 'player-stats-'));
  if (asRoot) chmodSync(dir, 0o777);
  const data = join(dir, 'd');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LC_ALL: 'C',
    PGHOST: socket,
    PGPORT: SCRATCH_POSTGRES_PORT,
    PGDATABASE: 'postgres',
    PGUSER: 'postgres',
    PGSSLMODE: 'disable',
  };
  const server = (cmd: string, args: string[]) =>
    execFileSync(
      asRoot ? 'runuser' : join(PG_BIN!, cmd),
      asRoot ? ['-u', 'nobody', '--', join(PG_BIN!, cmd), ...args] : args,
      { cwd: dir, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
    );
  const psql = (sql: string): string =>
    execFileSync(
      join(PG_BIN!, 'psql'),
      ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose'],
      { env, input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }
    ).trim();
  /** What a statement answers as this role: 'ok', or the SQLSTATE that refused it. Nothing is kept. */
  const as = (role: string, sql: string): string => {
    try {
      psql(`begin; set local role ${role}; set local test.uid = '${PLAYER}'; ${sql}; rollback;`);
      return 'ok';
    } catch (error) {
      return (
        /ERROR:\s+(\w{5}):/.exec(String((error as { stderr?: string }).stderr))?.[1] ?? 'unreadable'
      );
    }
  };
  /** What the app sent after each hand until 2027-01-02, and the edit that could have moved a prize. */
  const OLD_PAGE = `insert into player_stats(user_id, club_id, hands_played, tournaments_played, tournaments_won)
    values ('${PLAYER}', '${CLUB}', 11, 0, 0) on conflict (user_id, club_id) do update set hands_played = excluded.hands_played`;
  const WRITES = {
    oldPage: OLD_PAGE,
    winnings: `update player_stats set total_winnings = 1000000 where user_id = '${PLAYER}'`,
    hands: `update player_stats set hands_dealt = 1000000 where user_id = '${PLAYER}'`,
    newRow: `insert into player_stats(user_id, club_id, total_winnings) values ('${PLAYER}', gen_random_uuid(), 9)`,
    gone: `delete from player_stats where user_id = '${PLAYER}'`,
  };
  const answers = (role: string) =>
    Object.fromEntries(Object.entries(WRITES).map(([name, sql]) => [name, as(role, sql)]));
  const every = (answer: string) =>
    Object.fromEntries(Object.keys(WRITES).map((name) => [name, answer]));

  beforeAll(() => {
    server('initdb', ['-D', data, '-U', 'postgres', '-A', 'trust']);
    const log = join(dir, 'log');
    const options = scratchPostgresListenOptions(socket);
    showServerLogWhenStartFails(log, () =>
      server('pg_ctl', ['-D', data, '-l', log, '-o', options, '-w', 'start'])
    );
    psql(`${SCHEMA}\n${rakeWriter};`);
  }, 60_000);

  afterAll(() => {
    try {
      server('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(socket, { recursive: true, force: true });
    }
  });

  it('was the defect: each of these was accepted', () => {
    expect(answers('authenticated')).toEqual(every('ok'));
  });

  it('installs, and what it declares as its live proof is true', () => {
    psql(MIGRATION);
    const proof = /^-- @live-proof: (.+)$/m.exec(MIGRATION)![1];
    expect(psql(`select ${proof}`)).toBe('t');
  });

  it('refuses every one of them, for a signed-in player and for a visitor', () => {
    expect(answers('authenticated')).toEqual(every('42501'));
    expect(answers('anon')).toEqual(every('42501'));
  });

  it('still lets a player read their own row', () => {
    expect(
      psql(
        `begin; set local role authenticated; set local test.uid = '${PLAYER}'; select total_winnings from player_stats; rollback;`
      )
    ).toBe('50');
  });

  it('keeps the read, and refuses a write a later grant would allow, once the row policy is gone', () => {
    psql(read(POLICY));
    const own = `begin; grant insert, update, delete on player_stats to authenticated;
      set local role authenticated; set local test.uid = '${PLAYER}';`;
    expect(psql(`${own} select total_winnings from player_stats; rollback;`)).toBe('50');
    expect(
      psql(`${own} with w as (${WRITES.winnings} returning 1) select count(*) from w; rollback;`)
    ).toBe('0');
    expect(() => psql(`${own} ${WRITES.newRow}; rollback;`)).toThrow(/row-level security/);
  });

  it('still lets the server write: as the service role, and through its own writer', () => {
    expect(as('service_role', WRITES.winnings)).toBe('ok');
    psql(`select public.apply_rakeback_player_stats('${RAKE}', '${PLAYER}', '${CLUB}', 1, 0.25);`);
    expect(
      psql(
        `select hands_played, total_rake::float8, total_winnings from player_stats where user_id = '${PLAYER}'`
      )
    ).toBe('11|0.25|50');
  });
});
