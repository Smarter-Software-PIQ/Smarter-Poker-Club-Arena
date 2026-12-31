/**
 * LAW: A SAVED HAND IS NOT MARKED IN PLAY AGAIN (2026-12-31)
 *
 * Registry: docs/laws.d/a-saved-hand-is-not-marked-in-play-again.md
 *
 * The engine sends a hand save again when its reply is late. The second copy
 * rewrote the hand's f06_hand_dispatch row and then waited for the table row,
 * while the same hand's post-commit work held the table row and waited to delete
 * that dispatch row. PostgreSQL ended one of them: 14 deadlocks in 19 hours.
 *
 * The proof runs the installed guard and the real completion trigger in two real
 * sessions, and first shows that the guard before the fix deadlocks there.
 */
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrationCorpus } from './helpers/migrationCorpus';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from './helpers/scratchPostgres';

const GUARD =
  /create\s+or\s+replace\s+function\s+smarter_private\.f06_hand_dispatch_guard\s*\([\s\S]*?\bAS\s+(\$\w*\$)[\s\S]*?\1/i;
const SAVED = 'FROM public.hand_atomic_commits c WHERE c.table_id=tid AND c.hand_number=hn';

const guard = (() => {
  const found = migrationCorpus()
    .map(({ sql }) => GUARD.exec(sql)?.[0])
    .filter((sql): sql is string => Boolean(sql))
    .pop();
  if (!found) throw new Error('no migration defines f06_hand_dispatch_guard');
  return found;
})();
/** The same function with only the new test taken out: what ran before the fix. */
const guardBefore = guard.replace(/^.*FROM public\.hand_atomic_commits c.*\n/m, '');

const TABLE = '20000000-0000-4000-8000-000000000001';
const HAND = '30000000-0000-4000-8000-000000000001';
const PERMIT = '10000000-0000-4000-8000-000000000001';

describe('a saved hand is not marked in play again', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const scratch = mkdtempSync(resolve(tmpdir(), 'saved-hand-'));
  const socket = scratchPostgresSocket();
  const data = resolve(scratch, 'data');
  const log = resolve(scratch, 'pg.log');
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

  const server = (cmd: string, args: string[]) => {
    const quoted = args.map((a) => `'${a.replace(/'/g, "'\\''")}'`).join(' ');
    return asRoot
      ? execFileSync('su', ['-s', '/bin/sh', 'nobody', '-c', `"${bin}/${cmd}" ${quoted}`], {
          env,
          stdio: 'pipe',
        })
      : execFileSync(`${bin}/${cmd}`, args, { env, stdio: 'pipe' });
  };
  const psqlArgs = ['-q', '-X', '-v', 'ON_ERROR_STOP=1', '-tA'];
  const sql = (q: string) =>
    execFileSync(`${bin}/psql`, psqlArgs, { env, input: q, encoding: 'utf8' }).trim();
  /** A session of its own: its exit code and everything it said. */
  const session = (q: string) =>
    new Promise<{ code: number | null; said: string }>((done) => {
      const child = spawn(`${bin}/psql`, psqlArgs, { env });
      let said = '';
      child.stdout.on('data', (d) => (said += d));
      child.stderr.on('data', (d) => (said += d));
      child.on('close', (code) => done({ code, said }));
      child.stdin.end(q);
    });
  const until = async (q: string) => {
    for (let i = 0; i < 200; i++) {
      if (sql(q) === 't') return;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`never became true: ${q}`);
  };

  const reset = (definition: string) =>
    sql(`
      TRUNCATE smarter_private.f06_hand_dispatch, smarter_private.f06_hand_permits,
               smarter_private.f06_operations, public.hand_atomic_commits, public.tables CASCADE;
      INSERT INTO public.tables VALUES ('${TABLE}');
      INSERT INTO smarter_private.f06_hand_permits VALUES ('${PERMIT}','${TABLE}',1000001,'reserved',NULL);
      ${definition};
      SELECT smarter_private.f06_hand_dispatch_guard('${TABLE}', 1000001);
    `);
  const saveTheHand = () =>
    sql(`INSERT INTO public.hand_atomic_commits VALUES ('${TABLE}',1000001,'${HAND}',NULL);`);

  /** The copy of the save against the hand's own post-commit work, both real sessions. */
  async function race(definition: string) {
    reset(definition);
    saveTheHand();
    const postCommit = session(`
      SET application_name = 'post-commit';
      BEGIN;
      SELECT 1 FROM public.tables WHERE id='${TABLE}' FOR UPDATE;
      SELECT pg_advisory_lock(1);
      UPDATE public.hand_atomic_commits SET post_commit_completed_at=clock_timestamp() WHERE hand_id='${HAND}';
      COMMIT;`);
    // Lock 1 is held by this session until the copy is waiting for the table.
    await until(
      `SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE application_name='post-commit' AND wait_event='advisory')`
    );
    const copy = session(`
      SET application_name = 'copy';
      BEGIN;
      SELECT smarter_private.f06_hand_dispatch_guard('${TABLE}', 1000001);
      SELECT 1 FROM public.tables WHERE id='${TABLE}' FOR UPDATE;
      COMMIT;`);
    await until(
      `SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE application_name='copy' AND wait_event_type='Lock')`
    );
    sql(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name='gate';`);
    return Promise.all([postCommit, copy]);
  }

  let gates: Promise<unknown>[] = [];
  const holdTheGate = async () => {
    gates.push(
      session(
        `SET application_name='gate'; SELECT pg_advisory_lock(1); SELECT pg_sleep(60); SELECT 1;`
      )
    );
    await until(
      `SELECT EXISTS(SELECT 1 FROM pg_locks WHERE locktype='advisory' AND objid=1 AND granted)`
    );
  };

  beforeAll(() => {
    if (!bin) throw new Error('PostgreSQL binaries are required for this proof');
    if (asRoot) chmodSync(scratch, 0o777);
    server('initdb', ['-D', data, '--auth=trust', '--encoding=UTF8', '--locale=C']);
    showServerLogWhenStartFails(log, () =>
      server('pg_ctl', ['-D', data, '-l', log, '-o', scratchPostgresListenOptions(socket), 'start'])
    );
    sql(`
      CREATE SCHEMA smarter_private;
      CREATE TABLE public.tables (id uuid PRIMARY KEY);
      CREATE TABLE smarter_private.f06_hand_permits (permit_id uuid PRIMARY KEY, table_id uuid,
        hand_number bigint, state text, evidence_id uuid, UNIQUE (table_id, hand_number));
      CREATE TABLE smarter_private.f06_hand_dispatch (
        permit_id uuid PRIMARY KEY REFERENCES smarter_private.f06_hand_permits, xid bigint);
      CREATE TABLE smarter_private.f06_operations (source_table_id uuid, state text);
      CREATE TABLE public.hand_atomic_commits (table_id uuid, hand_number bigint, hand_id uuid UNIQUE,
        post_commit_completed_at timestamptz, PRIMARY KEY (table_id, hand_number));
      -- f06_accept_hand as production runs it.
      CREATE FUNCTION smarter_private.f06_accept_hand() RETURNS trigger LANGUAGE plpgsql AS $t$
      BEGIN
       IF NEW.post_commit_completed_at IS NOT NULL THEN
       UPDATE smarter_private.f06_hand_permits SET state='accepted',evidence_id=NEW.hand_id
       WHERE table_id=NEW.table_id AND hand_number=NEW.hand_number AND state='reserved';
       DELETE FROM smarter_private.f06_hand_dispatch d USING smarter_private.f06_hand_permits h WHERE h.permit_id=d.permit_id AND h.table_id=NEW.table_id AND h.hand_number=NEW.hand_number;
       END IF;
       RETURN NEW;
      END $t$;
      CREATE TRIGGER zzzz_f06_accepted_hand AFTER INSERT OR UPDATE OF post_commit_completed_at
        ON public.hand_atomic_commits FOR EACH ROW EXECUTE FUNCTION smarter_private.f06_accept_hand();
    `);
  }, 60_000);

  afterAll(async () => {
    try {
      server('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    } catch {
      // never started
    }
    await Promise.all(gates);
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  });

  it('the newest guard looks for the saved hand after the fence and before the mark', () => {
    const fence = guard.indexOf('F06_HAND_PERMIT_FENCED');
    const saved = guard.indexOf(SAVED);
    const mark = guard.indexOf('INSERT INTO smarter_private.f06_hand_dispatch');
    expect(fence).toBeGreaterThan(-1);
    expect(saved).toBeGreaterThan(fence);
    expect(mark).toBeGreaterThan(saved);
    expect(guardBefore).not.toContain(SAVED);
  });

  it('before the fix the two sessions deadlock', async () => {
    await holdTheGate();
    const results = await race(guardBefore);
    expect(results.map((r) => r.said).join('\n')).toContain('deadlock detected');
  }, 30_000);

  it('with the fix both finish, and the hand ends accepted with no mark left', async () => {
    await holdTheGate();
    const results = await race(guard);
    expect(results.map((r) => r.said).join('\n')).not.toContain('ERROR');
    expect(results.map((r) => r.code)).toEqual([0, 0]);
    expect(sql(`SELECT state FROM smarter_private.f06_hand_permits`)).toBe('accepted');
    expect(sql(`SELECT count(*) FROM smarter_private.f06_hand_dispatch`)).toBe('0');
  }, 30_000);

  it('a hand that is not saved yet is still marked with its own transaction', () => {
    reset(guard);
    expect(
      sql(`BEGIN; SELECT smarter_private.f06_hand_dispatch_guard('${TABLE}', 1000001);
           SELECT xid = txid_current() FROM smarter_private.f06_hand_dispatch; COMMIT;`)
    ).toBe('t');
  });

  it('a copy of a saved hand leaves the first save its mark', () => {
    reset(guard);
    const first = sql(`SELECT xid FROM smarter_private.f06_hand_dispatch`);
    saveTheHand();
    sql(`SELECT smarter_private.f06_hand_dispatch_guard('${TABLE}', 1000001);`);
    expect(sql(`SELECT xid FROM smarter_private.f06_hand_dispatch`)).toBe(first);
  });

  it('a fenced permit and a hand without one are still refused', async () => {
    for (const state of ['never_started', 'aborted_unsettled']) {
      reset(guard);
      saveTheHand();
      sql(`UPDATE smarter_private.f06_hand_permits SET state='${state}'`);
      const fenced = await session(
        `SELECT smarter_private.f06_hand_dispatch_guard('${TABLE}', 1000001);`
      );
      expect(fenced.said).toContain('F06_HAND_PERMIT_FENCED');
    }
    sql(`INSERT INTO smarter_private.f06_operations VALUES ('${TABLE}','park_requested')`);
    const unpermitted = await session(
      `SELECT smarter_private.f06_hand_dispatch_guard('${TABLE}', 1000002);`
    );
    expect(unpermitted.said).toContain('F06_UNPERMITTED_HAND');
  });
});
