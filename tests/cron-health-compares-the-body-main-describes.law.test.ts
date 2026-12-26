/**
 * CRON HEALTH COMPARES PRODUCTION WITH THE BODY MAIN DESCRIBES (2026-12-25).
 *
 * 20261216163000 changed fn_ca_cron_failure_watch by an anchored edit (read the
 * definition, replace one exact piece, execute it). Cron Health looked only
 * for full definitions, compared production with the body before that edit and
 * failed on every run for nine days. The rule for an edit it cannot replay is
 * "could not tell", never "agrees" and never "differs".
 */
import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  WATCHED_GUARD_FUNCTIONS,
  currentFunctionBody,
  extractLatestFunctionBody,
  sqlBodyMd5,
} from '../scripts/ci/verify-alarm-drill-and-cron-watch.mjs';

const MIGRATIONS = resolve(__dirname, '../supabase/migrations');
const FN = 'public.fn_x';
const define = (body: string) =>
  `CREATE OR REPLACE FUNCTION ${FN}()\n RETURNS int\nAS $function$${body}$function$;\n`;
const edit = (from: string, to: string) => `DO $edit$
DECLARE
  v_fn regprocedure := '${FN}()'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old text := $old$${from}$old$;
  v_new text := $new$${to}$new$;
BEGIN
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'anchor';
  END IF;
  v_def := replace(v_def, v_old, v_new);
  EXECUTE v_def;
END $edit$;
`;

function read(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'cron-body-'));
  try {
    for (const [name, sql] of Object.entries(files)) writeFileSync(join(dir, name), sql);
    return currentFunctionBody(dir, FN);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('the body main describes includes its anchored edits', () => {
  it('replays every edit after the definition, in version order', () => {
    const r = read({
      '1_define.sql': define(' select a; '),
      '2_edit.sql': edit('select a', 'select b'),
      '3_edit.sql': edit('select b', 'select c'),
    });
    expect(r).toMatchObject({
      body: ' select c; ',
      edits: ['2_edit.sql', '3_edit.sql'],
      unread: [],
    });
  });

  it('a later full definition starts again', () => {
    const r = read({
      '1_define.sql': define(' select a; '),
      '2_edit.sql': edit('select a', 'select b'),
      '3_define.sql': define(' select z; '),
    });
    expect(r).toMatchObject({ body: ' select z; ', edits: [] });
  });

  it('says it could not read an edit whose anchor is not there, or that is not two literals', () => {
    const lost = read({ '1.sql': define(' select a; '), '2.sql': edit('select q', 'x') });
    expect(lost?.unread).toHaveLength(1);
    const odd = read({
      '1.sql': define(' select a; '),
      '2.sql': `DO $e$ BEGIN EXECUTE regexp_replace(pg_get_functiondef('${FN}()'::regprocedure), 'a', 'b'); END $e$;\n`,
    });
    expect(odd?.unread).toHaveLength(1);
  });

  it('a block that only reads the definition edits nothing', () => {
    const r = read({
      '1.sql': define(' select a; '),
      '2.sql': `DO $p$ BEGIN IF md5(pg_get_functiondef('${FN}()'::regprocedure)) <> 'x' THEN RAISE EXCEPTION 'drift'; END IF; END $p$;\n`,
    });
    expect(r).toMatchObject({ edits: [], unread: [] });
  });

  it('every watched function can be read from main, so its next change cannot blind the check', () => {
    for (const name of WATCHED_GUARD_FUNCTIONS)
      expect({ name, unread: currentFunctionBody(MIGRATIONS, name)?.unread }).toEqual({
        name,
        unread: [],
      });
  });

  it('answers production for the edited cron watch, where the old reading did not', () => {
    // normalized_md5 of fn_ca_watched_guard_hashes(), read from production 2026-12-25.
    const live = '3b81e923f9577dac740159adf5c392c7';
    const watch = 'public.fn_ca_cron_failure_watch';
    const through = '20261216163000_wave7c_hotpath_indexes_crons_and_autovacuum.sql';
    const now = currentFunctionBody(MIGRATIONS, watch)!;
    // A later migration may change it again; this holds for as long as none has.
    if (now.edits.at(-1) === through) expect(sqlBodyMd5(now.body)).toBe(live);
    expect(sqlBodyMd5(extractLatestFunctionBody(MIGRATIONS, watch)!.body)).not.toBe(live);
  });

  it('the check uses that body and refuses to guess', () => {
    const src = readFileSync(resolve(__dirname, '../scripts/ci/check-cron-health.mjs'), 'utf8');
    expect(src).toContain('currentFunctionBody(migrationsDir, row.qualified_name)');
    expect(src).toContain('COULD NOT TELL whether');
  });
});
