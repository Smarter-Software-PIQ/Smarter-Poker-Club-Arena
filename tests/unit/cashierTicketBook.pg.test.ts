/**
 * THE CASHIER TICKET BOOK, ON A REAL POSTGRESQL (Dan 2026-12-10).
 *
 * Installs 20261211012558 (book, cancel with a reason, owner daily limit) and
 * 20261211012603 (the two triggers on tournament_tickets) on a scratch server
 * and runs tests/unit/fixtures/cashier-ticket-book-cases.sql against them:
 * every new ticket tells its holder, a failed notice never blocks a ticket,
 * the owner's daily limit refuses the ticket that would pass it (CATL1) and
 * never limits platform awards or the owner, a take-back keeps its reason and
 * tells the holder once, and the book shows each viewer only what is theirs.
 * Both files are installed twice to prove a replay is harmless.
 */
import { expect, it } from 'vitest';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const BOOK =
  'supabase/migrations/20261211012558_cashier_ticket_book_cancel_reason_and_daily_send_limit.sql';
const TRIGGERS =
  'supabase/migrations/20261211012603_tickets_tell_their_holder_and_keep_the_daily_send_limit.sql';

it('notifies holders, keeps the daily limit and records every take-back reason', () => {
  const root = resolve(__dirname, '../..');
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin)
    throw new Error('PostgreSQL binaries are required for the cashier ticket book qualification');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const serverUser = 'nobody';
  const cache = asRoot ? tmpdir() : resolve(root, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'cashier-ticket-book-'));
  if (asRoot) chmodSync(scratch, 0o777);
  const socket = scratchPostgresSocket();
  const data = resolve(scratch, 'data');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LC_ALL: process.env.LC_ALL || 'C',
    PGHOST: socket,
    PGPORT: SCRATCH_POSTGRES_PORT,
    PGDATABASE: 'postgres',
    PGUSER: asRoot ? serverUser : process.env.USER || 'runner',
    PGSSLMODE: 'disable',
    PGTZ: 'UTC',
  };
  delete env.PGSERVICE;
  delete env.PGSERVICEFILE;
  const server = (cmd: string) => cmd === 'initdb' || cmd === 'pg_ctl';
  const run = (cmd: string, args: string[], input?: string) =>
    asRoot && server(cmd)
      ? execFileSync('runuser', ['-u', serverUser, '--', `${bin}/${cmd}`, ...args], {
          cwd: scratch,
          env,
          input,
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'pipe'],
        })
      : execFileSync(`${bin}/${cmd}`, args, {
          cwd: root,
          env,
          input,
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'pipe'],
        });
  const sql = (text: string) => run('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-q'], text);
  const file = (path: string) => readFileSync(resolve(root, path), 'utf8');
  let started = false;
  try {
    run('initdb', ['-D', data, '-A', 'trust']);
    showServerLogWhenStartFails(resolve(scratch, 'postgres.log'), () =>
      run('pg_ctl', [
        '-D',
        data,
        '-l',
        resolve(scratch, 'postgres.log'),
        '-o',
        scratchPostgresListenOptions(socket),
        '-w',
        'start',
      ])
    );
    started = true;

    sql(file('tests/unit/fixtures/cashier-ticket-book.sql'));
    const [setup, checks] = file('tests/unit/fixtures/cashier-roster-tickets.sql').split('BEGIN;');
    sql(setup);
    const inventory = file(
      'supabase/migrations/20261220151038_cashier_roster_ticket_inventory.sql'
    );
    sql(inventory);
    sql(inventory);
    sql('BEGIN;' + checks);
    // The triggers refuse to install before the book (their preimage check).
    expect(() => sql(file(TRIGGERS))).toThrow(/TICKET_TRIGGERS_PRECONDITION/);
    for (let pass = 0; pass < 2; pass++) {
      sql(file(BOOK));
      sql(file(TRIGGERS));
    }
    const out = run(
      'psql',
      ['-X', '-v', 'ON_ERROR_STOP=1', '-q', '-At'],
      file('tests/unit/fixtures/cashier-ticket-book-cases.sql')
    );
    expect(out).toContain('ALL_TICKET_BOOK_CASES_PASSED');
  } finally {
    if (started) {
      try {
        run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
      } catch {
        /* already stopped */
      }
    }
    rmSync(scratch, { recursive: true, force: true });
  }
}, 120_000);
