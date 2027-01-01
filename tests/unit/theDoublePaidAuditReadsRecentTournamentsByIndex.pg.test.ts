/**
 * Native PostgreSQL proof for
 * `20261217193633_the_double_paid_audit_reads_recent_tournaments_by_index.sql`
 * (PostgreSQL 17 in CI; any local 16+ works).
 *
 * On a throwaway instance (never production) it proves:
 *   1. The body the migration replaces is byte-for-byte the one its guard
 *      measured on production (md5 b4ac29d1...), copied from 20260909090022.
 *   2. The migration installs over it, index first, and reruns as a no-op.
 *   3. For every window asked (NULL, 0, 1, 24, 72, 100000 hours) the new
 *      plpgsql body returns exactly the rows, values and order of the old
 *      sql body: same tournaments, players, places, amounts, payment counts,
 *      sources, excess chips and last paid times.
 *   4. A call reads tournaments, tournament_payouts and
 *      wallet_credit_idempotency by index only: zero sequential scans,
 *      where the old body, as installed on production, read whole tables.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { postgresBin } from '../helpers/postgresBin';

const ROOT = resolve(__dirname, '../..');
const MIG = join(
  ROOT,
  'supabase/migrations/20261217193633_the_double_paid_audit_reads_recent_tournaments_by_index.sql'
);
const OLD = join(
  ROOT,
  'supabase/migrations/20260909090022_a_payout_row_is_not_a_payment_and_the_detector_counts_chips.sql'
);

const bin = postgresBin();

const scratchParent = process.env.PG_SCRATCH_PARENT || process.env.RUNNER_TEMP || tmpdir();
// initdb refuses root; a root container runs the server as nobody.
const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
const server = (cmd: string, args: string[]) =>
  asRoot
    ? execFileSync('runuser', ['-u', 'nobody', '--', `${bin}/${cmd}`, ...args], {
        env,
        stdio: 'pipe',
      })
    : execFileSync(`${bin}/${cmd}`, args, { env, stdio: 'pipe' });
let scratch = '';
let started = false;
const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: 'C', LANG: 'C' };
for (const k of Object.keys(env)) if (k.startsWith('PG')) delete env[k];

function psql(sql: string, extra: string[] = []) {
  const r = spawnSync(
    `${bin}/psql`,
    [
      '-h',
      join(scratch, 's'),
      '-p',
      '5432',
      '-U',
      'postgres',
      '-d',
      'postgres',
      '-X',
      '-q',
      '-v',
      'ON_ERROR_STOP=1',
      ...extra,
    ],
    { input: sql, encoding: 'utf8', env, maxBuffer: 16 * 1024 * 1024 }
  );
  return {
    status: r.status ?? 1,
    out: (r.stdout ?? '') + (r.stderr ?? ''),
    stdout: (r.stdout ?? '').trim(),
  };
}
const ok = (sql: string) => {
  const r = psql(sql, ['-A', '-t']);
  expect(r.status, r.out.slice(-3000)).toBe(0);
  return r.stdout;
};

/** The old sql body exactly as 20260909090022 installed it. */
function oldFunctionSql(): string {
  const text = readFileSync(OLD, 'utf8');
  const start = text.indexOf(
    'CREATE OR REPLACE FUNCTION public.fn_tournament_double_paid_obligations('
  );
  const end = text.indexOf('$function$;', start) + '$function$;'.length;
  expect(start).toBeGreaterThan(-1);
  return text.slice(start, end);
}

const SEED = `
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
  CREATE TABLE public.tournaments (
    id uuid PRIMARY KEY, name text NOT NULL, status text NOT NULL DEFAULT 'COMPLETED',
    created_at timestamptz DEFAULT now(), ended_at timestamptz,
    filler text);
  CREATE TABLE public.tournament_payouts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tournament_id uuid NOT NULL,
    user_id uuid NOT NULL, position integer, amount numeric(15,2) NOT NULL,
    source text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
    paid_at timestamptz NOT NULL DEFAULT now(), idempotency_key text, filler text);
  CREATE INDEX idx_tournament_payouts_tournament ON public.tournament_payouts (tournament_id);
  CREATE TABLE public.wallet_credit_idempotency (
    key text PRIMARY KEY, user_id uuid, amount numeric,
    created_at timestamptz NOT NULL DEFAULT now());
  CREATE INDEX wallet_credit_idempotency_key_pattern_idx
    ON public.wallet_credit_idempotency (key text_pattern_ops);

  -- 60,000 old tournaments (ended weeks ago) with paid places, the bulk the
  -- audit must never read, and 300 recent ones (last 3 days) with the cases.
  INSERT INTO public.tournaments (id, name, ended_at, filler)
  SELECT md5('t'||g)::uuid, 'Old '||g, now() - interval '30 days' - g * interval '1 minute', repeat('x', 200)
    FROM generate_series(1, 60000) g;
  INSERT INTO public.tournaments (id, name, ended_at, status)
  SELECT md5('r'||g)::uuid, 'Recent '||g,
         CASE WHEN g % 50 = 0 THEN NULL ELSE now() - (g % 72) * interval '1 hour' - interval '5 minutes' END,
         CASE WHEN g % 7 = 0 THEN 'CANCELLED' WHEN g % 11 = 0 THEN 'completed' ELSE 'COMPLETED' END
    FROM generate_series(1, 300) g;

  -- Every tournament pays places 1-3 by 'structure', each with its key.
  INSERT INTO public.tournament_payouts (tournament_id, user_id, position, amount, source, paid_at, idempotency_key, filler)
  SELECT t.id, md5(t.id::text||p)::uuid, p, 100.00 / p, 'structure', coalesce(t.ended_at, now()),
         'tourney:'||t.id||':prize:'||p, repeat('y', 120)
    FROM public.tournaments t, generate_series(1, 3) p;
  INSERT INTO public.wallet_credit_idempotency (key, user_id, amount, created_at)
  SELECT idempotency_key, user_id, amount, paid_at FROM public.tournament_payouts;

  -- The double payments on recent events: a second path paid the same place.
  INSERT INTO public.tournament_payouts (tournament_id, user_id, position, amount, source, paid_at, idempotency_key)
  SELECT t.id, md5(t.id::text||1)::uuid, 1, 100.00,
         (ARRAY['reconcile','overlay_backpay','spin_backpay'])[1 + g % 3],
         coalesce(t.ended_at, now()) + interval '2 minutes',
         'tourney:'||t.id||':repair:'||g
    FROM generate_series(1, 300) g JOIN public.tournaments t ON t.id = md5('r'||g)::uuid
   WHERE g % 3 = 0;
  -- Registered keys for most repairs; every fifth one is a claim with no credit.
  INSERT INTO public.wallet_credit_idempotency (key, user_id, amount)
  SELECT idempotency_key, user_id, amount FROM public.tournament_payouts
   WHERE idempotency_key LIKE 'tourney:%:repair:%' AND right(idempotency_key, 1) NOT IN ('0', '5');
  -- Same path twice (one source): not a double payment.
  INSERT INTO public.tournament_payouts (tournament_id, user_id, position, amount, source, paid_at, idempotency_key)
  SELECT t.id, md5(t.id::text||2)::uuid, 2, 50.00, 'structure', coalesce(t.ended_at, now()), 'tourney:'||t.id||':again:2'
    FROM generate_series(1, 300, 4) g JOIN public.tournaments t ON t.id = md5('r'||g)::uuid;
  INSERT INTO public.wallet_credit_idempotency (key, user_id, amount)
  SELECT idempotency_key, user_id, amount FROM public.tournament_payouts WHERE idempotency_key LIKE '%:again:2';
  -- A bounty repeat and a NULL key: both ignored by the audit.
  INSERT INTO public.tournament_payouts (tournament_id, user_id, position, amount, source, paid_at, idempotency_key)
  SELECT t.id, md5(t.id::text||3)::uuid, 3, 33.33, 'bounty', coalesce(t.ended_at, now()), 'tourney:'||t.id||':bounty'
    FROM generate_series(2, 300, 5) g JOIN public.tournaments t ON t.id = md5('r'||g)::uuid;
  INSERT INTO public.tournament_payouts (tournament_id, user_id, position, amount, source, paid_at, idempotency_key)
  SELECT t.id, md5(t.id::text||3)::uuid, 3, 33.33, 'reconcile', coalesce(t.ended_at, now()), NULL
    FROM generate_series(4, 300, 5) g JOIN public.tournaments t ON t.id = md5('r'||g)::uuid;
  -- Old events doubled too: only a window that reaches back counts them.
  INSERT INTO public.tournament_payouts (tournament_id, user_id, position, amount, source, paid_at, idempotency_key)
  SELECT t.id, md5(t.id::text||1)::uuid, 1, 100.00, 'overlay_backpay', t.ended_at, 'tourney:'||t.id||':old-repair'
    FROM generate_series(1, 60000, 997) g JOIN public.tournaments t ON t.id = md5('t'||g)::uuid;
  INSERT INTO public.wallet_credit_idempotency (key, user_id, amount)
  SELECT idempotency_key, user_id, amount FROM public.tournament_payouts WHERE idempotency_key LIKE '%:old-repair';

  VACUUM ANALYZE public.tournaments;
  VACUUM ANALYZE public.tournament_payouts;
  VACUUM ANALYZE public.wallet_credit_idempotency;
`;

const HOURS = ['NULL', '0', '1', '24', '72', '100000'];
const answer = (fn: string, h: string) =>
  ok(`SELECT coalesce(json_agg(to_jsonb(r))::text, '[]') FROM public.${fn}(${h}) r;`);

function seqScans(): Record<string, number> {
  const out = ok(`SELECT pg_stat_force_next_flush();
    SELECT json_object_agg(relname, seq_scan) FROM pg_stat_user_tables
     WHERE relname IN ('tournaments','tournament_payouts','wallet_credit_idempotency');`);
  return JSON.parse(out.split('\n').pop() as string);
}

describe.skipIf(!bin)(
  'the double-paid audit reads recent tournaments by index (native PostgreSQL)',
  () => {
    const baseline: Record<string, string> = {};

    beforeAll(() => {
      scratch = mkdtempSync(join(scratchParent, 'doublepaid-'));
      const data = join(scratch, 'd');
      const sock = join(scratch, 's');
      mkdirSync(sock, { recursive: true });
      if (asRoot) {
        chmodSync(scratch, 0o777);
        chmodSync(sock, 0o777);
      }
      server('initdb', ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-sync', '-E', 'UTF8']);
      server('pg_ctl', [
        '-D',
        data,
        '-l',
        join(scratch, 'pg.log'),
        '-o',
        `-k ${sock} -h '' -p 5432 -c fsync=off -c synchronous_commit=off`,
        '-w',
        'start',
      ]);
      started = true;
      ok(SEED);
      ok(oldFunctionSql());
      // A frozen copy of the old body, to compare against after the migration.
      ok(
        oldFunctionSql().replace(
          'public.fn_tournament_double_paid_obligations(',
          'public.old_double_paid_obligations('
        )
      );
    }, 180_000);

    afterAll(() => {
      if (started) {
        try {
          server('pg_ctl', ['-D', join(scratch, 'd'), '-m', 'immediate', 'stop']);
        } catch {
          /* already stopped */
        }
      }
      if (scratch) rmSync(scratch, { recursive: true, force: true });
    });

    it('replaces exactly the body measured on production', () => {
      expect(
        ok(`SELECT md5(prosrc) FROM pg_proc
                WHERE oid = 'public.fn_tournament_double_paid_obligations(integer)'::regprocedure`)
      ).toBe('b4ac29d18cf384d6a6094c8c3bdda09a');
      // As production runs it today (no ended_at index): whole tables are read.
      const a = seqScans();
      for (const h of HOURS) baseline[h] = answer('fn_tournament_double_paid_obligations', h);
      for (let i = 0; i < 8; i++) answer('fn_tournament_double_paid_obligations', '24');
      const b = seqScans();
      const full = ['tournaments', 'tournament_payouts', 'wallet_credit_idempotency'].reduce(
        (n, t) => n + (b[t] - a[t]),
        0
      );
      expect(full, 'the old body read whole tables').toBeGreaterThan(0);
      // The seed really contains double payments inside and outside 24 hours.
      expect(JSON.parse(baseline['24']).length).toBeGreaterThan(5);
      expect(JSON.parse(baseline['100000']).length).toBeGreaterThan(
        JSON.parse(baseline['72']).length
      );
    });

    it('installs, and a rerun is a no-op', () => {
      for (let i = 0; i < 2; i++) {
        const r = psql(readFileSync(MIG, 'utf8'), ['-A', '-t']);
        expect(r.status, r.out.slice(-3000)).toBe(0);
      }
      expect(
        ok(`SELECT l.lanname || ' ' || array_to_string(p.proconfig, ',') || ' ' || p.prosecdef
                 FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
                WHERE p.oid = 'public.fn_tournament_double_paid_obligations(integer)'::regprocedure`)
      ).toBe('plpgsql search_path=public, pg_temp,plan_cache_mode=force_custom_plan true');
      expect(
        ok(`SELECT has_function_privilege('authenticated', 'public.fn_tournament_double_paid_obligations(integer)', 'EXECUTE')
                   || ' ' || has_function_privilege('service_role', 'public.fn_tournament_double_paid_obligations(integer)', 'EXECUTE')`)
      ).toBe('false true');
    });

    it('returns the same rows, values and order as the old body for every window', () => {
      for (const h of HOURS) {
        const now = answer('fn_tournament_double_paid_obligations', h);
        const frozenCopy = answer('old_double_paid_obligations', h);
        expect(now, `p_hours=${h}`).toBe(baseline[h]);
        expect(frozenCopy, `p_hours=${h} (frozen copy)`).toBe(baseline[h]);
      }
    });

    it('reads the three tables by index only', () => {
      // More than five calls, so a cached plan would have gone generic.
      const a = seqScans();
      for (let i = 0; i < 8; i++) answer('fn_tournament_double_paid_obligations', '24');
      const b = seqScans();
      for (const t of ['tournaments', 'tournament_payouts', 'wallet_credit_idempotency']) {
        expect(b[t] - a[t], `${t} sequential scans by the new body`).toBe(0);
      }
    });
  }
);
