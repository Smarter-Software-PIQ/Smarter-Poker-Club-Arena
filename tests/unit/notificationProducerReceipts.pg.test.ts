/**
 * A PLAYER NOTICE THAT FAILS KEEPS A DURABLE RECEIPT, ON A REAL POSTGRESQL
 * (notification producer audit, 2026-12-11).
 *
 * Builds the five money and prize notice producers with their exact live
 * bodies (tests/unit/fixtures/notification-producer-receipts.sql), installs
 * 20261211142826 twice (a replay is harmless) and runs
 * tests/unit/fixtures/notification-producer-receipts-cases.sql: a failed or
 * silently dropped notice never undoes the payment, award, ticket, take-back
 * or unlock, and always leaves a failed receipt holding the owed notice plus
 * one fleet-addressed alert; the explicit delivery writes it once under the
 * same id and resolves only that alert; a take-back replay no longer hides a
 * lost notice behind its reason row.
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

const RECEIPTS =
  'supabase/migrations/20261211142826_a_player_notice_that_fails_keeps_a_durable_receipt.sql';
const BOOK =
  'supabase/migrations/20261211012558_cashier_ticket_book_cancel_reason_and_daily_send_limit.sql';
const TRIGGERS =
  'supabase/migrations/20261211012603_tickets_tell_their_holder_and_keep_the_daily_send_limit.sql';

it('keeps a durable receipt and alert for every player notice that cannot be written', () => {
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
    throw new Error('PostgreSQL binaries are required for the notification producer qualification');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const serverUser = 'nobody';
  const cache = asRoot ? tmpdir() : resolve(root, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'notification-producer-receipts-'));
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
    sql(file(BOOK));
    sql(file(TRIGGERS));
    sql(file('tests/unit/fixtures/notification-producer-receipts.sql'));
    // A changed producer refuses the install instead of overwriting a fix.
    sql(
      "CREATE OR REPLACE FUNCTION public.fn_ca_ticket_tells_its_holder() RETURNS trigger LANGUAGE plpgsql AS $x$ BEGIN RETURN NULL; END $x$;"
    );
    expect(() => sql(file(RECEIPTS))).toThrow(/notification_producer_preimage_changed/);
    // The book migration restores the exact live body.
    sql(file(BOOK));
    for (let pass = 0; pass < 2; pass++) sql(file(RECEIPTS));
    const out = run(
      'psql',
      ['-X', '-v', 'ON_ERROR_STOP=1', '-q', '-At'],
      file('tests/unit/fixtures/notification-producer-receipts-cases.sql')
    );
    expect(out).toContain('ALL_NOTIFICATION_PRODUCER_CASES_PASSED');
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
