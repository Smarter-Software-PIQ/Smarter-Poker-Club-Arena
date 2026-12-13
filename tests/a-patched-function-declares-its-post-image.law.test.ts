/**
 * A PATCHED FUNCTION DECLARES ITS POST-IMAGE (2026-12-08).
 *
 * The pre-image collision checker (scripts/ci/check-migration-preimage-
 * collisions.mjs) knows a function's installed md5 only from migrations that
 * declare their post-images. 20261208213000 pinned and patched nine functions
 * without declaring what it left behind, so the checker still believed an
 * October md5 for fn_diamond_game_state and refused the next correct pin.
 * From 20261209012000 on, every function a migration pins by pre-image md5
 * must also declare its post-image in the same file (a VALUES tuple, a DO
 * $post...$ assertion or a @live-proof md5), so the checker always reads what
 * is really installed.
 *
 * 2026-12-11: a verified recording is byte-identical to what production ran
 * and cannot gain a line, so it declares its post-images in its manifest row
 * (`postImages` in scripts/ci/recorded-migrations.manifest.json), which the
 * checker reads the same way. The rule is not lifted for it: a recording that
 * pins a function and declares nothing in either place still fails here.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  extractMigrationMd5Pins,
  findPreimageCollisions,
  recordedPostImages,
} from '../scripts/ci/check-migration-preimage-collisions.mjs';

const REPO = join(__dirname, '..');
const FROM = '20261209012000';
/**
 * Cutoff for single-MD5 VALUES pre-image loops (`values-single-pre`).
 * Three historical installed migrations from 2026-12-10..11 (20261210071250,
 * 20261210191912, 20261211142400) used single-MD5 VALUES pre-image loops
 * before the analyzer extracted that form; every migration after 20261211150000
 * is bound by the post-image rule for `values-single-pre` too.
 */
const VALUES_SINGLE_PRE_FROM = '20261211150000';

/** Every `<file>: <function>` a migration pins without declaring what it leaves installed. */
function undeclared(repo: string): string[] {
  const dir = join(repo, 'supabase', 'migrations');
  const missing: string[] = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql') && f >= FROM)) {
    const { preImages, postImages } = extractMigrationMd5Pins(
      readFileSync(join(dir, file), 'utf8')
    );
    const declared = new Set(
      [...postImages, ...recordedPostImages(file, { repo })].map(
        (p: { normalizedSig: string }) => p.normalizedSig
      )
    );
    for (const pre of preImages as Array<{ normalizedSig: string; kind?: string }>) {
      if (pre.kind === 'values-single-pre' && file < VALUES_SINGLE_PRE_FROM) continue;
      if (!declared.has(pre.normalizedSig)) missing.push(`${file}: ${pre.normalizedSig}`);
    }
  }
  return missing;
}

const SIG = 'public.fn_x()';
const BEFORE = '1'.repeat(32);
const AFTER = '2'.repeat(32);
/** A migration that pins SIG by pre-image md5 and declares no post-image, as a recording does. */
const pin = (md5: string) =>
  `BEGIN;\nDO $pre$ BEGIN IF md5(pg_get_functiondef('${SIG}'::regprocedure)) IS DISTINCT FROM '${md5}' THEN RAISE EXCEPTION 'PREIMAGE'; END IF; END $pre$;\nCOMMIT;\n`;
const RECORDED = '20261210000001_a_recording_that_pins_a_function.sql';

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});
/** A throwaway repository holding one pinned migration and, when given, its manifest row. */
function fixtureRepo(row?: { md5?: string; postImages?: unknown }): string {
  const repo = mkdtempSync(join(tmpdir(), 'post-image-law-'));
  scratch.push(repo);
  mkdirSync(join(repo, 'supabase', 'migrations'), { recursive: true });
  mkdirSync(join(repo, 'scripts', 'ci'), { recursive: true });
  const sql = pin(BEFORE);
  writeFileSync(join(repo, 'supabase', 'migrations', RECORDED), sql);
  const recordings = row
    ? [
        {
          version: RECORDED.slice(0, 14),
          file: `supabase/migrations/${RECORDED}`,
          md5: row.md5 ?? createHash('md5').update(sql).digest('hex'),
          ...(row.postImages === undefined ? {} : { postImages: row.postImages }),
        },
      ]
    : [];
  writeFileSync(
    join(repo, 'scripts', 'ci', 'recorded-migrations.manifest.json'),
    JSON.stringify({ recordings })
  );
  return repo;
}

describe('a migration that pins a function also declares what it leaves installed', () => {
  it(`every pinned function from ${FROM} on has a declared post-image`, () => {
    expect(undeclared(REPO), 'Declare the post-image md5 of every function you pin').toEqual([]);
  });

  it('the first migration under the rule declares all nine functions, including the seven 20261208213000 left undeclared', () => {
    const { postImages } = extractMigrationMd5Pins(
      readFileSync(
        join(
          REPO,
          'supabase',
          'migrations',
          '20261209012000_diamond_game_books_count_what_the_wheel_funded.sql'
        ),
        'utf8'
      )
    );
    expect(postImages).toHaveLength(9);
  });

  it('a verified recording declares its post-images in its manifest row', () => {
    const repo = fixtureRepo({ postImages: [{ function: SIG, md5: AFTER }] });
    expect(recordedPostImages(RECORDED, { repo })).toMatchObject([
      { normalizedSig: SIG, md5: AFTER },
    ]);
    expect(undeclared(repo)).toEqual([]);
  });

  it('the rule still binds a recording: one that pins a function and declares nothing fails', () => {
    const silent = fixtureRepo({});
    expect(recordedPostImages(RECORDED, { repo: silent })).toEqual([]);
    expect(undeclared(silent)).toEqual([`${RECORDED}: ${SIG}`]);
    // A declaration for some other function does not cover the one it pins.
    const other = fixtureRepo({ postImages: [{ function: 'public.fn_y()', md5: AFTER }] });
    expect(undeclared(other)).toEqual([`${RECORDED}: ${SIG}`]);
    // A malformed declaration is not a declaration.
    const malformed = fixtureRepo({ postImages: [{ function: SIG, md5: 'not-an-md5' }] });
    expect(undeclared(malformed)).toEqual([`${RECORDED}: ${SIG}`]);
  });

  it('only a verified recording may use the manifest: new work and an edited recording get nothing from it', () => {
    // No manifest row at all: new work, bound by the in-file rule.
    const fresh = fixtureRepo();
    expect(recordedPostImages(RECORDED, { repo: fresh })).toEqual([]);
    expect(undeclared(fresh)).toEqual([`${RECORDED}: ${SIG}`]);
    // A row whose md5 is not the file's: the file is not what production ran, so it is new work.
    const forged = fixtureRepo({
      md5: '0'.repeat(32),
      postImages: [{ function: SIG, md5: AFTER }],
    });
    expect(recordedPostImages(RECORDED, { repo: forged })).toEqual([]);
    expect(undeclared(forged)).toEqual([`${RECORDED}: ${SIG}`]);
    // Real new work in this repository gets nothing from the real manifest either.
    expect(
      recordedPostImages('20261209012000_diamond_game_books_count_what_the_wheel_funded.sql', {
        repo: REPO,
      })
    ).toEqual([]);
  });

  it('the checker reads a recorded post-image: a later pin of the old body is a collision, a pin of the recorded body is not', () => {
    const recording = {
      file: `supabase/migrations/${RECORDED}`,
      sql: pin(BEFORE),
      recordedPostImages: [{ sig: SIG, normalizedSig: SIG, md5: AFTER, line: 0 }],
    };
    const stale = { file: 'supabase/migrations/20261210000002_stale.sql', sql: pin(BEFORE) };
    const right = { file: 'supabase/migrations/20261210000002_right.sql', sql: pin(AFTER) };
    expect(findPreimageCollisions([recording, stale]).map((c: { file: string }) => c.file)).toEqual(
      [stale.file]
    );
    expect(findPreimageCollisions([recording, right])).toEqual([]);
  });

  it('binds single-MD5 VALUES pre-image loops from 20261211150000 on and accepts matching DO $postimage$ VALUES loops', () => {
    const repo = mkdtempSync(join(tmpdir(), 'post-image-values-law-'));
    scratch.push(repo);
    mkdirSync(join(repo, 'supabase', 'migrations'), { recursive: true });
    mkdirSync(join(repo, 'scripts', 'ci'), { recursive: true });
    writeFileSync(
      join(repo, 'scripts', 'ci', 'recorded-migrations.manifest.json'),
      JSON.stringify({ recordings: [] })
    );
    const preOnlySql = `BEGIN;
DO $preimage$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES ('${SIG}', '${BEFORE}')) AS t(sig, expected) LOOP
    IF md5(pg_get_functiondef(r.sig::regprocedure)) IS DISTINCT FROM r.expected THEN
      RAISE EXCEPTION 'PREIMAGE';
    END IF;
  END LOOP;
END $preimage$;
COMMIT;\n`;
    const file = '20261213120000_values_pre_without_post.sql';
    writeFileSync(join(repo, 'supabase', 'migrations', file), preOnlySql);
    expect(undeclared(repo)).toEqual([`${file}: ${SIG}`]);

    const withPostSql = `${preOnlySql.replace('COMMIT;', '')}
DO $postimage$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES ('${SIG}', '${AFTER}', true)) AS t(sig, expected, secdef) LOOP
    IF md5(pg_get_functiondef(r.sig::regprocedure)) IS DISTINCT FROM r.expected THEN
      RAISE EXCEPTION 'POSTIMAGE';
    END IF;
  END LOOP;
END $postimage$;
COMMIT;\n`;
    writeFileSync(join(repo, 'supabase', 'migrations', file), withPostSql);
    expect(undeclared(repo)).toEqual([]);
  });
});
