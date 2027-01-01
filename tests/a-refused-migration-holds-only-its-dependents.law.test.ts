/**
 * LAW: A REFUSED MIGRATION HOLDS ONLY WHAT MAY DEPEND ON IT (2026-12-26).
 *
 * On December 26 production refused 20261226012415 (its own statement
 * timeout, a clean rollback). Every newer merged file then failed behind it,
 * 23 runs in about three hours, related or not. The order they waited for
 * exists because installing a newer file over a missing older one can be an
 * inversion (incident 90972d77). So:
 *   1. a newer file passes a refused one only when both texts were read
 *      completely and name no object in common; "dependent" and "could not
 *      tell" are different answers and both wait;
 *   2. what waits is itself waited for;
 *   3. REFUSED means the applier said so AND production's history, read again,
 *      does not hold the file. Unknown, a crash and a committed file whose
 *      live proof failed stop everything;
 *   4. the refused file installs later, after newer independent ones.
 */
import { describe, expect, it } from 'vitest';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import {
  independence,
  readMigration,
  verifyAnchoredFunctionEditDoBlock,
} from '../scripts/ci/migration-independence.mjs';
import { extractFailedMigrationFile } from '../scripts/ci/migration-apply-refusal-alert.mjs';
import {
  BATCH_BUDGET_MS,
  drainNewerBlocked,
  installOlderFirst,
  outcomeOf,
  pendingOlderFiles,
} from '../scripts/ci/install-older-merged-first.mjs';

const ROOT = resolve(__dirname, '..');
const DIR = resolve(ROOT, 'supabase/migrations');
const ALL = readdirSync(DIR);
const real = (version: string) => ALL.find((f) => f.startsWith(`${version}_`)) as string;
const realSql = (f: string) => readFileSync(resolve(DIR, f), 'utf8');

const A = '20261226010000_older.sql';
const B = '20261226020000_newer.sql';
const C = '20261226030000_third.sql';
const tx = (body: string) =>
  `BEGIN;\nSET LOCAL lock_timeout = '2s';\nSET LOCAL statement_timeout = '8s';\n${body}\nCOMMIT;\n`;
const fn = (name: string, body = 'SELECT 1') =>
  `CREATE OR REPLACE FUNCTION public.${name}() RETURNS integer LANGUAGE sql AS $f$ ${body} $f$;`;
const verdict = (older: string, newer: string) =>
  independence({ older: A, olderSql: older, newer: B, newerSql: newer }).verdict;

/** Run the ordering step for `target`; `answers` maps a file to the applier's outcome (default 0). */
async function order(
  target: string,
  sql: Record<string, string>,
  answers: Record<string, number>,
  cost = 0
) {
  const sent: string[] = [];
  const lines: string[] = [];
  let now = 0;
  const readSql = (f: string) => sql[f];
  const code = await installOlderFirst({
    target,
    plan: pendingOlderFiles({ target, files: Object.keys(sql), readSql, installed: [] }),
    readSql,
    send: (f: string) => ((now += cost), sent.push(f), answers[f] ?? 0),
    log: (m: string) => lines.push(m),
    clock: () => now,
  });
  return { code, sent, log: lines.join('\n') };
}

describe('the December 26 files', () => {
  const REFUSED = real('20261226012415');
  const BEHIND = [
    '20261226022504',
    '20261226024124',
    '20261226024815',
    '20261226044347',
    '20261226044400',
    '20261226045607',
  ].map(real);

  it('none of the six would have passed: the refused file rewrites functions with SQL built at run time', async () => {
    for (const newer of BEHIND) {
      const r = independence({
        older: REFUSED,
        olderSql: realSql(REFUSED),
        newer,
        newerSql: realSql(newer),
      });
      expect(r.verdict, newer).toBe('could-not-tell');
      expect(r.why).toContain(REFUSED);
      expect(r.why).toContain('EXECUTE');
    }
    const files = [REFUSED, ...BEHIND];
    const target = files[files.length - 1];
    const run = await order(target, Object.fromEntries(files.map((f) => [f, realSql(f)])), {
      [REFUSED]: 1,
    });
    expect(run.code).toBe(1);
    expect(run.sent).toEqual([REFUSED]);
    expect(extractFailedMigrationFile(run.log)).toBe(REFUSED);
  });

  it('had the dead-cash-hand file been the refused one, the promo cashout file would have installed, and the first one after it', async () => {
    const hand = real('20261226024815');
    const promo = real('20261226044400');
    const sql = { [hand]: realSql(hand), [promo]: realSql(promo) };
    const run = await order(promo, sql, { [hand]: 1 });
    expect(run.sent).toEqual([hand]);
    expect(run.code).toBe(0);
    // Its log must not read as "this run failed on the older file".
    expect(extractFailedMigrationFile(run.log)).toBeNull();
    // The repaired older file: nothing about a newer installed version stops it.
    const plan = pendingOlderFiles({
      target: hand,
      files: Object.keys(sql),
      readSql: (f: string) => sql[f],
      installed: [{ version: promo.slice(0, 14), name: promo.slice(15, -4) }],
    });
    expect(plan.install).toEqual([]);
    expect(realSql(promo)).not.toContain(hand.slice(0, 14));
  });

  it('two promo files that share functions, and the pair of incident 90972d77, never pass each other', () => {
    for (const [older, newer] of [
      ['20261226044347', '20261226044400'],
      ['20261121005533', '20261121024624'],
    ].map((pair) => pair.map(real))) {
      const r = independence({
        older,
        olderSql: realSql(older),
        newer,
        newerSql: realSql(newer),
      });
      expect(r.verdict, `${older} ${newer}`).not.toBe('independent');
    }
  });
});

describe('what counts as an object in common', () => {
  const plain = tx(fn('fn_a', 'SELECT count(*)::int FROM public.table_a'));

  it('nothing shared: independent', () => {
    expect(verdict(plain, tx(fn('fn_b', 'SELECT count(*)::int FROM public.table_b')))).toBe(
      'independent'
    );
  });

  it.each([
    ['the same function replaced', tx(fn('fn_a'))],
    ['the same function in another schema', tx(fn('fn_a')).replace('public.', 'smarter_private.')],
    ['a call to what the older file defines', tx(fn('fn_b', 'SELECT public.fn_a()'))],
    ['an unqualified call', tx(fn('fn_b', 'SELECT fn_a()'))],
    ['an md5 guard on it', `-- @replaces-md5: public.fn_a()=0123\n${tx(fn('fn_b'))}`],
    [
      'a live proof that names it',
      `-- @live-proof: to_regprocedure('public.fn_a()') IS NOT NULL\n${tx(fn('fn_b'))}`,
    ],
    ['its name in a string', tx(fn('fn_b', "SELECT length('fn_a')"))],
    ['a table both only read', tx(fn('fn_b', 'SELECT 1 FROM public.table_a'))],
    ['a table in a comma join', tx(fn('fn_b', 'SELECT 1 FROM b, table_a t'))],
    ['a column added to that table', tx('ALTER TABLE public.table_a ADD COLUMN c integer;')],
    [
      'a trigger on it',
      tx('CREATE TRIGGER t AFTER INSERT ON table_a FOR EACH ROW EXECUTE FUNCTION public.fn_z();'),
    ],
    ['a policy on it', tx('CREATE POLICY p ON table_a FOR SELECT USING (true);')],
    ['an index on it', tx('CREATE INDEX i ON table_a (c);')],
    ['a quoted name', tx(fn('fn_b', 'SELECT 1 FROM "table_a"'))],
    ['the older version number in a comment', `-- needs ${A.slice(0, 14)}\n${tx(fn('fn_b'))}`],
  ])('%s: dependent', (_what, newer) => {
    expect(verdict(plain, newer)).toBe('dependent');
  });

  it('the older file writes a row about an option the newer file names: dependent', () => {
    expect(
      verdict(
        tx("SELECT public.fn_register('riverBluff');"),
        tx(fn('fn_b', "SELECT 1 WHERE 'riverBluff' = 'x'"))
      )
    ).toBe('dependent');
  });
});

describe('what cannot be read is could-not-tell, never independent', () => {
  const other = tx(fn('fn_other'));
  const either: [string, string][] = [
    [
      'EXECUTE',
      tx(
        fn('fn_b')
          .replace('LANGUAGE sql', 'LANGUAGE plpgsql')
          .replace('SELECT 1', 'BEGIN EXECUTE q; END')
      ),
    ],
    [
      'a DO block that rewrites a function',
      tx(
        "DO $d$ DECLARE d text := pg_get_functiondef('public.fn_b()'::regprocedure); BEGIN EXECUTE replace(d, 'a', 'b'); END $d$;"
      ),
    ],
    ['DDL inside a DO block', tx('DO $d$ BEGIN CREATE TABLE public.b (id int); END $d$;')],
    ['a computed catalog name', tx("DO $d$ BEGIN PERFORM ('public.' || 'b')::regclass; END $d$;")],
    [
      'a catalog scan',
      tx("DO $d$ BEGIN PERFORM 1 FROM pg_proc WHERE proname LIKE 'fn_%'; END $d$;"),
    ],
    ['a whole schema', tx('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon;')],
    ['CASCADE', tx('DROP TABLE public.b CASCADE;')],
    [
      'a CONCURRENTLY preamble',
      `CREATE INDEX CONCURRENTLY IF NOT EXISTS i ON public.b (c);\n${other}`,
    ],
    ['a statement it does not know', tx('CREATE EXTENSION hstore;')],
    ['an unbalanced quote', tx("DO $d$ it's $d$;")],
    ['an unterminated body', 'BEGIN; DO $d$ BEGIN END; COMMIT;'],
    ['an irregular quoted name', tx('ALTER TABLE public."Order Items" ADD COLUMN c int;')],
    ['an empty file', ' '],
  ];
  it.each(either)('%s, in either file', (_what, sql) => {
    expect(verdict(sql, tx(fn('fn_zz')))).toBe('could-not-tell');
    expect(verdict(tx(fn('fn_zz')), sql)).toBe('could-not-tell');
  });

  it.each([
    ['a row change', tx('INSERT INTO public.b (c) VALUES (1);')],
    ['a function call', tx('SELECT public.fn_far();')],
    ['a row change in a DO block', tx('DO $d$ BEGIN UPDATE public.b SET c = 1; END $d$;')],
    [
      'a DO block that runs what it does not define',
      tx('DO $d$ BEGIN PERFORM public.fn_far(); END $d$;'),
    ],
  ])('%s as the NEWER file installs, whose reach is not in its text', (_what, sql) => {
    expect(verdict(other, sql)).toBe('could-not-tell');
    expect(verdict(sql, tx(fn('fn_zz')))).toBe('independent');
  });
});

describe('the ordering step', () => {
  const sql = { [A]: tx(fn('fn_a')), [B]: tx(fn('fn_b')), [C]: tx(fn('fn_c')) };

  it('a proven refusal: independent files install, and the target after them', async () => {
    const run = await order(C, sql, { [A]: 1 });
    expect(run.sent).toEqual([A, B]);
    expect(run.code).toBe(0);
  });

  it('a dependent file waits, and so does what depends on the waiting file', async () => {
    const chain = {
      ...sql,
      [B]: tx(fn('fn_b', 'SELECT public.fn_a()')),
      [C]: tx(fn('fn_c', 'SELECT public.fn_b()')),
    };
    const run = await order(C, chain, { [A]: 1 });
    expect(run.sent).toEqual([A]);
    expect(run.code).toBe(1);
    expect(run.log).toContain(`REFUSED: older ${A} did not install (exit 1), so ${C} was NOT sent`);
  });

  it('the log keeps dependent and could-not-tell apart', async () => {
    const mixed = {
      ...sql,
      [B]: tx(fn('fn_b', 'SELECT public.fn_a()')),
      [C]: tx('DROP TABLE public.zz CASCADE;'),
    };
    const run = await order(C, mixed, { [A]: 1 });
    expect(run.log).toContain(`${B} waits for ${A}, not installed (dependent on ${A}`);
    expect(run.log).toContain('(could-not-tell on');
  });

  it('an unknown outcome still blocks everything, independent or not', async () => {
    const run = await order(C, sql, { [A]: 3 });
    expect(run.sent).toEqual([A]);
    expect(run.code).toBe(3);
    expect(run.log).toContain('UNKNOWN');
  });

  it('a failure not proven uninstalled blocks everything too', async () => {
    const run = await order(C, sql, { [A]: 2 });
    expect(run.sent).toEqual([A]);
    expect(run.code).toBe(1);
  });

  it('a refusal that took the run’s time sends nothing more, so one job never waits twice', async () => {
    const run = await order(B, { [A]: sql[A], [B]: sql[B] }, { [A]: 1 }, BATCH_BUDGET_MS);
    expect(run.code).toBe(1);
    expect(run.log).toContain("took this run's time");
  });
});

describe('REFUSED is proven, not assumed from an exit code', () => {
  const stated = '[apply] REFUSED after 10099ms\n[apply] ERROR 57014: canceling statement\n';
  const ask = (status: number | null, stderr: string, rows: unknown[] | Error) =>
    outcomeOf({
      file: A,
      status,
      stderr,
      files: [A, B],
      readHistory: async () => {
        if (rows instanceof Error) throw rows;
        return rows;
      },
    });

  it('needs the applier’s own word and a history that does not hold the file', async () => {
    expect(await ask(0, '', [])).toBe(0);
    expect(await ask(1, stated, [])).toBe(1);
    expect(await ask(1, stated, [{ version: A.slice(0, 14), name: 'older' }])).toBe(2);
    expect(await ask(1, stated, new Error('connection lost'))).toBe(2);
    expect(await ask(1, 'TypeError: x is not a function', [])).toBe(2);
    expect(await ask(1, '[apply] POST-COMMIT LIVE-PROOF FAILED (1/1 proof(s) failed).', [])).toBe(
      2
    );
    expect(await ask(3, '[apply] UNKNOWN: could not connect', [])).toBe(3);
    expect(await ask(null, stated, [])).toBe(3);
  });

  it('the applier still states every refusal this way, and an unknown never', () => {
    const src = readFileSync(resolve(ROOT, 'scripts/ci/apply-recorded-migration.mjs'), 'utf8');
    expect(src).toContain('console.error(`[apply] REFUSED: ${msg}`)');
    expect(src).toContain("`[apply] ${definiteRefusal ? 'REFUSED' : 'UNKNOWN'} after ");
    expect(src).toContain('[apply] POST-COMMIT LIVE-PROOF FAILED');
  });
});

describe('the drain after a target that passed a refused file', () => {
  const sql: Record<string, string> = {
    [A]: tx(fn('fn_a')),
    [C]: tx(fn('fn_c', 'SELECT public.fn_a()')),
    '20261226040000_fourth.sql': tx(fn('fn_d')),
  };
  const drain = async (install: string[], olderPending: string[], refused: string[] = []) => {
    const sent: string[] = [];
    const lines: string[] = [];
    const code = await drainNewerBlocked({
      target: B,
      plan: { install, windowQueued: [], superseded: [], deferredByCycle: [], heldByFreeze: false },
      olderPending,
      readSql: (f: string) => sql[f],
      send: (f: string) => (sent.push(f), refused.includes(f) ? 1 : 0),
      log: (m: string) => lines.push(m),
    });
    return { code, sent, log: lines.join('\n') };
  };
  const newer = [C, '20261226040000_fourth.sql'];

  it('holds each newer file to the same test against what is still pending below', async () => {
    const run = await drain(newer, [A]);
    expect(run.sent).toEqual(['20261226040000_fourth.sql']);
    expect(run.code).toBe(0);
    expect(run.log).toContain(`1 wait(s) for a file not installed: ${C}`);
  });

  it('a newer file it had refused keeps the run red and is the file the alert names', async () => {
    const run = await drain(newer, [], [C]);
    expect(run.sent).toEqual(newer);
    expect(run.code).toBe(1);
    expect(extractFailedMigrationFile(run.log)).toBe(C);
  });
});

describe('the real script, with a stand-in applier and history', () => {
  const run = (target: string, how: string) => {
    const dir = mkdtempSync(join(tmpdir(), 'refused-migration-'));
    try {
      mkdirSync(join(dir, 'supabase/migrations'), { recursive: true });
      mkdirSync(join(dir, 'node_modules/pg'), { recursive: true });
      mkdirSync(join(dir, 'server/src/maintenance'), { recursive: true });
      cpSync(resolve(ROOT, 'scripts/ci'), join(dir, 'scripts/ci'), {
        recursive: true,
        filter: (f) => f.endsWith('/scripts/ci') || f.endsWith('.mjs'),
      });
      const policy = 'server/src/maintenance/maintenanceSchedulePolicy.json';
      cpSync(resolve(ROOT, policy), join(dir, policy));
      writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
      for (const [f, name] of [
        [A, 'fn_a'],
        [B, 'fn_b'],
      ])
        writeFileSync(join(dir, 'supabase/migrations', f), tx(fn(name)));
      writeFileSync(join(dir, 'installed.json'), '[]');
      writeFileSync(
        join(dir, 'node_modules/pg/package.json'),
        '{"name":"pg","type":"module","main":"i.js"}'
      );
      writeFileSync(
        join(dir, 'node_modules/pg/i.js'),
        `import { readFileSync } from 'node:fs';
        export default { Client: class {
          async connect() {} async end() {}
          async query() { return { rows: JSON.parse(readFileSync('installed.json', 'utf8')) }; }
        } };`
      );
      writeFileSync(
        join(dir, 'scripts/ci/apply-recorded-migration.mjs'),
        `import { appendFileSync, writeFileSync } from 'node:fs';
        const f = process.argv[process.argv.indexOf('--migration') + 1];
        appendFileSync('sent.txt', f + '\\n');
        if (f === '${A}') { ${how} }`
      );
      const r = spawnSync(
        process.execPath,
        ['scripts/ci/install-older-merged-first.mjs', '--migration', target],
        {
          cwd: dir,
          encoding: 'utf8',
          env: { PATH: process.env.PATH ?? '', DATABASE_URL: 'postgres://nobody@localhost/none' },
        }
      );
      const sent = existsSync(join(dir, 'sent.txt'))
        ? readFileSync(join(dir, 'sent.txt'), 'utf8').trim().split('\n')
        : [];
      return { code: r.status, out: r.stdout, err: r.stderr, sent };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const refuse = "console.error('[apply] REFUSED after 9ms'); process.exit(1);";

  it('a stated refusal lets an independent target through and still prints the refusal', () => {
    const r = run(B, refuse);
    expect(r.sent).toEqual([A]);
    expect(r.err).toContain('[apply] REFUSED after 9ms');
    expect(r.out).toContain(`${B} is independent of every older file not installed (${A})`);
    expect(r.code).toBe(0);
  });

  it('a committed file that failed its proof, a crash and an unknown let nothing through', () => {
    const committed = `writeFileSync('installed.json', '[{"version":"${A.slice(0, 14)}","name":"older"}]');`;
    expect(run(B, committed + refuse).code).toBe(1);
    expect(run(B, "throw new Error('crash');").code).toBe(1);
    expect(run(B, "console.error('[apply] UNKNOWN: lost'); process.exit(3);").code).toBe(3);
  });
}, 60_000);

describe('the wiring', () => {
  it('the drain is given the older pending files, and nothing retries or sleeps', () => {
    const src = readFileSync(resolve(ROOT, 'scripts/ci/install-older-merged-first.mjs'), 'utf8');
    expect(src).toMatch(/olderPending: pendingOlderFiles\(\{[^}]*\}\)\.install/);
    expect(src).toContain('readHistory: readInstalled');
    expect(src).not.toMatch(/setTimeout|setInterval/);
  });

  it('single-table pg_constraint / pg_trigger literal regclass guards do not cause false could-not-tell', () => {
    const olderWithConstraintGuard = tx(`
      DO $c$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
           WHERE conrelid = 'public.table_alpha'::regclass
             AND conname = 'table_alpha_check'
        ) THEN
          PERFORM 1;
        END IF;
      END $c$;
    `);
    const newerOtherTable = tx(fn('fn_beta_only', 'SELECT count(*) FROM public.table_beta'));
    const newerSameTable = tx(fn('fn_alpha_only', 'SELECT count(*) FROM public.table_alpha'));
    expect(verdict(olderWithConstraintGuard, newerOtherTable)).toBe('independent');
    expect(verdict(olderWithConstraintGuard, newerSameTable)).toBe('dependent');

    // An unscoped pg_constraint scan (no conrelid literal) still fails closed to could-not-tell.
    const unscopedScan = tx(`
      DO $c$
      BEGIN
        IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'anything') THEN
          PERFORM 1;
        END IF;
      END $c$;
    `);
    expect(verdict(unscopedScan, newerOtherTable)).toBe('could-not-tell');
  });

  it('classifies single-target anchored + uniqueness-checked DO $edit$ blocks as readable and detects independence and same-function/table conflicts', () => {
    const validAnchoredEditDollar = tx(`
      DO $edit$
      DECLARE
        v_src text := pg_get_functiondef('public.fn_alpha_target(uuid)'::regprocedure);
        v_old constant text := $old$SELECT count(*) FROM public.table_alpha WHERE id = p_id$old$;
        v_new constant text := $new$SELECT count(*) FROM public.table_alpha WHERE id = p_id AND active = true$new$;
      BEGIN
        IF position(v_old IN v_src) = 0 THEN
          RAISE EXCEPTION 'fn_alpha_target anchor missing';
        END IF;
        IF position(v_old IN substr(v_src, position(v_old IN v_src) + length(v_old))) > 0 THEN
          RAISE EXCEPTION 'fn_alpha_target anchor is not unique';
        END IF;
        v_src := replace(v_src, v_old, v_new);
        EXECUTE v_src;
      END
      $edit$;
    `);

    const validAnchoredEditSplitPart = tx(`
      DO $edit$
      DECLARE
        v_src text;
        v_old text := 'INSERT INTO table_gamma (id) VALUES (p_id)';
        v_new text := 'INSERT INTO table_gamma (id, seen) VALUES (p_id, true)';
      BEGIN
        v_src := pg_get_functiondef('smarter_private.fn_gamma_writer(uuid)'::regprocedure);
        IF strpos(v_src, v_old) <= 0 OR split_part(v_src, v_old, 3) <> '' THEN
          RAISE EXCEPTION 'fn_gamma_writer anchor missing or ambiguous';
        END IF;
        EXECUTE replace(v_src, v_old, v_new);
      END
      $edit$;
    `);

    const validAnchoredEditLengthDiff = tx(`
      DO $edit$
      DECLARE
        v_src text := pg_get_functiondef('public.fn_delta_calc(integer)'::regprocedure);
        v_old text := 'RETURN p_x + 1;';
        v_new text := 'RETURN p_x + 2;';
      BEGIN
        IF position(v_old IN v_src) = 0 THEN
          RAISE EXCEPTION 'missing anchor';
        END IF;
        IF (length(v_src) - length(replace(v_src, v_old, ''))) <> length(v_old) THEN
          RAISE EXCEPTION 'duplicate anchor';
        END IF;
        v_src := replace(v_src, v_old, v_new);
        EXECUTE v_src;
      END
      $edit$;
    `);

    // Readable both as older and as newer migration (INSERT inside replacement literal is function-body SQL, not outer DML!)
    expect(readMigration(A, validAnchoredEditDollar).readable).toBe(true);
    expect(readMigration(B, validAnchoredEditDollar, { newer: true }).readable).toBe(true);
    expect(readMigration(B, validAnchoredEditSplitPart, { newer: true }).readable).toBe(true);
    expect(readMigration(B, validAnchoredEditLengthDiff, { newer: true }).readable).toBe(true);

    // Unrelated function & table -> independent in both directions
    const unrelatedBeta = tx(
      fn('fn_beta_unrelated', 'SELECT count(*)::int FROM public.table_beta')
    );
    expect(verdict(validAnchoredEditDollar, unrelatedBeta)).toBe('independent');
    expect(verdict(unrelatedBeta, validAnchoredEditDollar)).toBe('independent');
    expect(verdict(validAnchoredEditDollar, validAnchoredEditSplitPart)).toBe('independent');

    // Same target function conflict -> dependent
    expect(verdict(validAnchoredEditDollar, tx(fn('fn_alpha_target')))).toBe('dependent');
    expect(
      verdict(
        validAnchoredEditDollar,
        `-- @replaces-md5: public.fn_alpha_target(uuid)=abcd\n${unrelatedBeta}`
      )
    ).toBe('dependent');

    // Same table conflict (both dollar-quoted and single-quoted unqualified table inside replacement!) -> dependent
    expect(
      verdict(
        validAnchoredEditDollar,
        tx(fn('fn_other_reader', 'SELECT 1 FROM public.table_alpha'))
      )
    ).toBe('dependent');
    expect(
      verdict(
        validAnchoredEditSplitPart,
        tx('ALTER TABLE public.table_gamma ADD COLUMN seen boolean;')
      )
    ).toBe('dependent');
  });

  it('rejects DO $edit$ blocks missing position=0 guard, missing uniqueness guard, with empty anchor, or with multi-target loops as could-not-tell', () => {
    const unrelated = tx(fn('fn_unrelated_clean', 'SELECT 1 FROM public.table_clean'));

    // 1. Missing position = 0 presence guard (uniqueness only: split_part(..., 3) is '' when anchor is absent!)
    const missingPresenceGuard = tx(`
      DO $edit$
      DECLARE
        v_src text := pg_get_functiondef('public.fn_alpha(uuid)'::regprocedure);
        v_old text := 'SELECT 1';
        v_new text := 'SELECT 2';
      BEGIN
        IF split_part(v_src, v_old, 3) <> '' THEN
          RAISE EXCEPTION 'duplicate';
        END IF;
        EXECUTE replace(v_src, v_old, v_new);
      END
      $edit$;
    `);

    // 2. Missing uniqueness guard (presence only)
    const missingUniquenessGuard = tx(`
      DO $edit$
      DECLARE
        v_src text := pg_get_functiondef('public.fn_alpha(uuid)'::regprocedure);
        v_old text := 'SELECT 1';
        v_new text := 'SELECT 2';
      BEGIN
        IF position(v_old IN v_src) = 0 THEN
          RAISE EXCEPTION 'missing';
        END IF;
        EXECUTE replace(v_src, v_old, v_new);
      END
      $edit$;
    `);

    // 3. Empty anchor literal
    const emptyAnchor = tx(`
      DO $edit$
      DECLARE
        v_src text := pg_get_functiondef('public.fn_alpha(uuid)'::regprocedure);
        v_old text := '';
        v_new text := 'SELECT 2';
      BEGIN
        IF position(v_old IN v_src) = 0 THEN
          RAISE EXCEPTION 'missing';
        END IF;
        IF split_part(v_src, v_old, 3) <> '' THEN
          RAISE EXCEPTION 'duplicate';
        END IF;
        EXECUTE replace(v_src, v_old, v_new);
      END
      $edit$;
    `);

    // 4. Multi-target FOR loop
    const multiTargetLoop = tx(`
      DO $edit$
      DECLARE
        v_sig text;
        v_src text;
        v_old text := 'SELECT 1';
        v_new text := 'SELECT 2';
      BEGIN
        FOR v_sig IN SELECT unnest(ARRAY['public.fn_a()', 'public.fn_b()']) LOOP
          v_src := pg_get_functiondef(v_sig::regprocedure);
          IF position(v_old IN v_src) = 0 OR split_part(v_src, v_old, 3) <> '' THEN
            RAISE EXCEPTION 'bad anchor';
          END IF;
          EXECUTE replace(v_src, v_old, v_new);
        END LOOP;
      END
      $edit$;
    `);

    // 5. Two different target function signatures in one DO block
    const twoFunctionsOneBlock = tx(`
      DO $edit$
      DECLARE
        v_src text := pg_get_functiondef('public.fn_a()'::regprocedure);
        v_other text := pg_get_functiondef('public.fn_b()'::regprocedure);
        v_old text := 'SELECT 1';
        v_new text := 'SELECT 2';
      BEGIN
        IF position(v_old IN v_src) = 0 OR split_part(v_src, v_old, 3) <> '' THEN
          RAISE EXCEPTION 'bad anchor';
        END IF;
        EXECUTE replace(v_src, v_old, v_new);
      END
      $edit$;
    `);

    for (const bad of [
      missingPresenceGuard,
      missingUniquenessGuard,
      emptyAnchor,
      multiTargetLoop,
      twoFunctionsOneBlock,
    ]) {
      const olderRes = independence({ older: A, olderSql: bad, newer: B, newerSql: unrelated });
      expect(olderRes.verdict).toBe('could-not-tell');
      expect(olderRes.why).toContain('EXECUTE');
      const newerRes = independence({ older: A, olderSql: unrelated, newer: B, newerSql: bad });
      expect(newerRes.verdict).toBe('could-not-tell');
      expect(newerRes.why).toContain('EXECUTE');
    }
    expect(verifyAnchoredFunctionEditDoBlock(null, [])).toEqual({ ok: false });
  });
});
