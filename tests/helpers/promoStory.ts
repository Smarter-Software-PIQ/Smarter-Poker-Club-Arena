import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  chownSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from './scratchPostgres';

const ROOT = resolve(__dirname, '../..');
const MIGRATIONS = join(ROOT, 'supabase/migrations');
const FIXTURES = join(ROOT, 'tests/fixtures/promo-scenarios');
const PG_BIN = [
  process.env.PG_BIN,
  '/opt/homebrew/opt/postgresql@17/bin',
  '/opt/homebrew/bin',
  '/usr/lib/postgresql/18/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
  '/usr/bin',
].find((dir) => dir && ['initdb', 'pg_ctl', 'psql'].every((n) => existsSync(`${dir}/${n}`)));

export interface PromoWallet {
  wallet: number;
  promo: number;
  wins: number;
  cashable: number;
  paid: number;
  owed: number;
  promoOnly: boolean;
}

/** Production's promo functions on a scratch PostgreSQL, plus the migrations a law is about. */
export class PromoStory {
  private constructor(
    private readonly dir: string,
    private readonly socket: string,
    private readonly env: NodeJS.ProcessEnv
  ) {}

  static start(migrationSuffixes: string[], neighbours = ''): PromoStory {
    const story = PromoStory.empty();
    story.play(readFileSync(join(FIXTURES, 'production-2026-12-24.sql'), 'utf8'));
    story.play(readFileSync(join(FIXTURES, 'story.sql'), 'utf8'));
    if (neighbours) story.play(neighbours);
    for (const suffix of migrationSuffixes) story.migrate(suffix);
    return story;
  }

  /** The same throwaway server with nothing in it yet. */
  static empty(): PromoStory {
    if (!PG_BIN) throw new Error('PostgreSQL binaries are required for this law');
    const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: 'C', LANG: 'C' };
    for (const key of Object.keys(env)) if (key.startsWith('PG')) delete env[key];
    const story = new PromoStory(
      mkdtempSync(join(tmpdir(), 'ca-promo-story-')),
      scratchPostgresSocket(),
      env
    );
    const data = join(story.dir, 'd');
    const log = join(story.dir, 'pg.log');
    story.server('initdb', ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale']);
    showServerLogWhenStartFails(log, () =>
      story.server('pg_ctl', [
        ...['-D', data, '-l', log, '-w'],
        ...['-o', `${scratchPostgresListenOptions(story.socket)} -c fsync=off -c timezone=UTC`],
        'start',
      ])
    );
    return story;
  }

  migrate(suffix: string) {
    const files = readdirSync(MIGRATIONS).filter((f) => f.endsWith(suffix));
    if (files.length !== 1) throw new Error(`migration ${suffix}: ${files.length} files`);
    this.play(readFileSync(join(MIGRATIONS, files[0]), 'utf8'));
  }

  /** PostgreSQL refuses to run as root, which is what some containers are. */
  private server(name: string, args: string[]) {
    const root = typeof process.getuid === 'function' && process.getuid() === 0;
    if (!root) {
      execFileSync(`${PG_BIN}/${name}`, args, { env: this.env, stdio: 'pipe' });
      return;
    }
    const id = (flag: string) =>
      Number(execFileSync('id', [flag, 'postgres'], { encoding: 'utf8' }).trim());
    const [uid, gid] = [id('-u'), id('-g')];
    chownSync(this.dir, uid, gid);
    chmodSync(this.dir, 0o755);
    execFileSync(`${PG_BIN}/${name}`, args, {
      env: this.env,
      stdio: 'pipe',
      uid,
      gid,
      cwd: this.dir,
    });
  }

  private psql(sql: string) {
    return spawnSync(
      `${PG_BIN}/psql`,
      [
        ...['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', this.socket],
        ...['-p', SCRATCH_POSTGRES_PORT, '-U', 'postgres', '-d', 'postgres'],
      ],
      { input: sql, encoding: 'utf8', env: this.env, maxBuffer: 64 * 1024 * 1024 }
    );
  }

  play(sql: string): string {
    const run = this.psql(sql);
    if (run.status !== 0) throw new Error(`psql failed (${run.status}): ${run.stderr}`);
    return run.stdout.trim();
  }

  /** What a second session answers to `second` while `first` is done but not committed. */
  during(first: string, second: string): string {
    const other = [
      `${PG_BIN}/psql -X -qAt -v ON_ERROR_STOP=1 -h ${this.socket}`,
      `-p ${SCRATCH_POSTGRES_PORT} -U postgres -d postgres -c '${second}' 2>&1`,
    ].join(' ');
    return this.play(`begin;\n${first}\n\\! ${other}\nrollback;`);
  }

  /**
   * Two sessions at once: `second` starts after `first` and may wait for it, and `rest` runs half a
   * second later in the session of `first`. What each said, and `done` for one that was not refused.
   */
  crossing(first: string, second: string, rest: string): { first: string; second: string } {
    const said = join(this.dir, 'second.out');
    const other = [
      `(${PG_BIN}/psql -X -qAt -v ON_ERROR_STOP=1 -h ${this.socket}`,
      `-p ${SCRATCH_POSTGRES_PORT} -U postgres -d postgres -c "set deadlock_timeout = '20s'; ${second}"`,
      `&& echo done; echo '[ended]') > ${said} 2>&1 &`,
    ].join(' ');
    writeFileSync(said, '');
    const refused = this.refusal(
      `set deadlock_timeout = '200ms'; begin;\n${first}\n\\! ${other}\nselect pg_sleep(0.5);\n${rest}\ncommit;`
    );
    // The second session ends as soon as the first lets go. Its words are read once it has ended: a
    // part of them was read as the whole on a busy machine (2027-01-01).
    const words = () => readFileSync(said, 'utf8').trimEnd();
    for (let tries = 0; tries < 600 && !words().endsWith('[ended]'); tries++)
      this.play('select pg_sleep(0.05)');
    if (!words().endsWith('[ended]')) throw new Error(`the second session never ended: ${words()}`);
    return { first: refused ?? 'done', second: words().slice(0, -'[ended]'.length).trim() };
  }

  /** The database's own refusal, or null when it allowed the statement. */
  refusal(sql: string): string | null {
    const run = this.psql(sql);
    return run.status === 0 ? null : run.stderr;
  }

  wallet(name: string): PromoWallet {
    const s = JSON.parse(
      this.play(`select fn_ca_promo_play_through_summary(cl(), lu('${name}'));`)
    );
    return {
      wallet: Number(s.wallet),
      promo: Number(s.wallet_locked),
      wins: Number(s.wallet_profit_locked),
      cashable: Number(s.cashable),
      paid: Number(s.fee_progress),
      owed: Number(s.fee_target),
      promoOnly: this.play(`select fn_ca_is_promo_only_player(cl(), lu('${name}'));`) === 't',
    };
  }

  stop() {
    this.server('pg_ctl', ['-D', join(this.dir, 'd'), '-m', 'immediate', 'stop']);
    rmSync(this.dir, { recursive: true, force: true });
    rmSync(this.socket, { recursive: true, force: true });
  }
}
