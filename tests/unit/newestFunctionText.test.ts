import { describe, expect, it } from 'vitest';
import {
  applyEdit,
  definitionIn,
  editsIn,
  functionNow,
  newestFunctionText,
} from '../helpers/newestFunctionText';

/** The helper the Phase 7 database law reads through: it must notice a rule leaving. */
describe('newestFunctionText', () => {
  it('takes the whole statement, not the text around it', () => {
    const f =
      'CREATE OR REPLACE FUNCTION public.f(a int) RETURNS int LANGUAGE sql AS $x$ SELECT 1 $x$';
    expect(definitionIn(`${f};\nSELECT 2;`, 'f')).toBe(f);
    expect(definitionIn(`${f};`, 'g')).toBeNull();
  });

  it('counts a block as an edit of the function it rewrites, not of one it asks about', () => {
    const sql = `DO $e$
DECLARE d text := pg_get_functiondef('public.f(int)'::regprocedure);
BEGIN
  IF to_regprocedure('public.g(int)') IS NOT NULL AND strpos(pg_get_functiondef('public.h(int)'::regprocedure), 'x') > 0
  THEN EXECUTE replace(d, 'a', 'b'); END IF;
END
$e$;`;
    expect(editsIn(sql, 'f')).toHaveLength(1);
    expect(editsIn(sql, 'g')).toHaveLength(0);
    expect(editsIn(sql, 'h')).toHaveLength(0);
  });

  it('carries out an edit whatever way it is written', () => {
    const edit = (declare: string, act: string) =>
      `DECLARE d text := pg_get_functiondef('public.f()'::regprocedure); ${declare} BEGIN IF (length(d) - length(replace(d, c_old, ''))) / length(c_old) <> 1 THEN RAISE EXCEPTION 'no'; END IF; ${act} END`;
    // A small anchor inside a longer rule: the rule is gone, and nothing named it.
    expect(
      applyEdit(
        'cap := CASE WHEN prime THEN 15 ELSE 75 END;',
        edit(
          `c_old constant text := 'ELSE 75 END'; c_new constant text := 'ELSE 100 END';`,
          'EXECUTE replace(d, c_old, c_new);'
        ),
        'f'
      )
    ).toBe('cap := CASE WHEN prime THEN 15 ELSE 100 END;');
    // Appended to what was found.
    expect(
      applyEdit(
        'a; b;',
        edit(`c_old constant text := $o$a;$o$;`, 'EXECUTE replace(d, c_old, c_old || $n$ c;$n$);'),
        'f'
      )
    ).toBe('a; c; b;');
    // One constant used for two replacements in turn, with a quoted quote.
    expect(
      applyEdit(
        `x 'y' z`,
        edit(
          'c_old text; c_new text;',
          `c_old := 'x'; c_new := 'X'; d := replace(d, c_old, c_new); c_old := '''y'''; c_new := 'Y'; d := replace(d, c_old, c_new); EXECUTE d;`
        ),
        'f'
      )
    ).toBe('X Y z');
  });

  it('throws rather than answer with an older body', () => {
    expect(() => applyEdit('a', `BEGIN EXECUTE replace(d, 'not there', 'b'); END`, 'f')).toThrow(
      /could not be carried out/
    );
    expect(() =>
      applyEdit('a', `BEGIN EXECUTE replace(d, 'a', some_function()); END`, 'f')
    ).toThrow(/cannot read/);
    expect(() => functionNow('fn_that_was_never_written')).toThrow(/no migration defines/);
  });

  it('follows a real function through its later edits', () => {
    // 20261224043000 defined it, 20261226143514 and 20261226151434 edited it.
    const prune = functionNow('sp_prune_hand_history');
    expect(prune.file >= '20261226151434').toBe(true);
    expect(newestFunctionText('sp_prune_hand_history')).not.toContain('ELSE 75 END');
  });
});
