/**
 * LAW: migration pre-image MD5 pins never collide with an earlier migration's post-image MD5.
 * ═══════════════════════════════════════════════════════════════════════════
 * When an earlier or concurrent migration in `supabase/migrations/` already
 * rewrites `schema.fn(args)` to post-image MD5 `Y`, a later migration
 * (>= 20261120000000) that still pins expected pre-image MD5 `X` (`X != Y`)
 * is guaranteed to fail with "pre-image drifted" on install. This law catches
 * those collisions statically before merge.
 */
import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import {
  PREIMAGE_COLLISION_CHECKED_FROM,
  checkMigrationsDir,
  extractMigrationMd5Pins,
  findPreimageCollisions,
  isPreimageCollisionChecked,
  normalizeSignature,
} from '../scripts/ci/check-migration-preimage-collisions.mjs';

const MIGRATIONS_DIR = join(__dirname, '..', 'supabase', 'migrations');

const MD5_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const MD5_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const MD5_C = 'cccccccccccccccccccccccccccccccc';

describe('migration pre-image MD5 freshness check', () => {
  // 20261206055414 rewrote reliability_proved_source_resolution in place by
  // anchored substitution with no MD5 pin, so 20261211142136's correct pin of
  // the live pre-image was reported against the 2026-12-03 post-image.
  const pinnedEarlier = {
    file: 'supabase/migrations/20261203000000_pins_post.sql',
    sql: `
      DO $subs$
      BEGIN
        FOR r IN SELECT * FROM (VALUES
          ('smarter_private.fn_proof(uuid)', '${'a'.repeat(32)}', '${'b'.repeat(32)}', ARRAY[$o$old$o$], ARRAY[$n$new$n$])
        ) AS t(sig, pre_md5, post_md5, olds, news) LOOP NULL; END LOOP;
      END $subs$;
    `,
  };
  const laterPin = {
    file: 'supabase/migrations/20261211000000_pins_live_pre.sql',
    sql: `
      DO $subs$
      BEGIN
        FOR r IN SELECT * FROM (VALUES
          ('smarter_private.fn_proof(uuid)', '${'c'.repeat(32)}', '${'d'.repeat(32)}', ARRAY[$o$x$o$], ARRAY[$n$y$n$])
        ) AS t(sig, pre_md5, post_md5, olds, news) LOOP NULL; END LOOP;
      END $subs$;
    `,
  };

  it('an unpinned in-place rewrite between them leaves the post-image unknown, not stale', () => {
    const rewrite = {
      file: 'supabase/migrations/20261206000000_unpinned_rewrite.sql',
      sql: `
        DO $edit$
        DECLARE
          v_fn regprocedure := 'smarter_private.fn_proof(uuid)'::regprocedure;
          v_def text := pg_get_functiondef(v_fn);
        BEGIN
          v_def := replace(v_def, $o$a$o$, $n$b$n$);
          EXECUTE v_def;
        END $edit$;
      `,
    };
    expect(findPreimageCollisions([pinnedEarlier, rewrite, laterPin])).toEqual([]);
  });

  it('a rewrite read from the catalog row between them also leaves the post-image unknown', () => {
    // 20261217154650 edited fn_sp_digest_attention this way, so 20261224221525's
    // correct pin of the live definition was reported against a December 10 one.
    const row = (statement: string) => ({
      file: 'supabase/migrations/20261206000000_catalog_row.sql',
      sql: `
        DO $install$
        DECLARE v_def text;
        BEGIN
          SELECT pg_get_functiondef(p.oid) INTO v_def FROM pg_catalog.pg_proc p
           WHERE p.oid = 'smarter_private.fn_proof(uuid)'::regprocedure;
          ${statement}
        END $install$;
      `,
    });
    expect(
      findPreimageCollisions([
        pinnedEarlier,
        row('EXECUTE replace(v_def, $o$a$o$, $n$b$n$);'),
        laterPin,
      ])
    ).toEqual([]);
    // Reading it only to look is not a rewrite: the stale pin is still caught.
    expect(
      findPreimageCollisions([
        pinnedEarlier,
        row("IF v_def = '' THEN RAISE EXCEPTION 'x'; END IF;"),
        laterPin,
      ])
    ).toHaveLength(1);
  });

  it('a VALUES loop that reads the catalog row, replaces and executes also leaves it unknown', () => {
    // 20261228150743 moved the free signup chips' dates this way, so the correct
    // pins of 20270101154551 were reported against December 23 definitions.
    const loop = (statement: string) => ({
      file: 'supabase/migrations/20261206000000_catalog_row_loop.sql',
      sql: `
        DO $extend$
        DECLARE r record; body text;
        BEGIN
          FOR r IN SELECT * FROM (VALUES
            ('smarter_private.fn_proof(uuid)', '${MD5_B}')
          ) AS reviewed(signature, pin) LOOP
            SELECT pg_get_functiondef(oid) INTO STRICT body
              FROM pg_proc WHERE oid = r.signature::regprocedure;
            ${statement}
          END LOOP;
        END $extend$;
      `,
    });
    expect(
      findPreimageCollisions([
        pinnedEarlier,
        loop("body := replace(body, 'a', 'b'); EXECUTE body;"),
        laterPin,
      ])
    ).toEqual([]);
    // Reading it only to look is not a rewrite: the stale pin is still caught.
    expect(
      findPreimageCollisions([
        pinnedEarlier,
        loop("IF body = '' THEN RAISE EXCEPTION 'x'; END IF;"),
        laterPin,
      ])
    ).toHaveLength(1);
  });

  it('an unpinned VALUES-loop in-place rewrite between them also leaves the post-image unknown', () => {
    // 20261110214134 rewrote fn_lightning_form_hand via a VALUES loop casting
    // `r.sig::regprocedure` with no MD5 pin; nested $a$...$a$ replacement text
    // must be stripped while outer signature literals clear the stale post-image.
    const valuesRewrite = {
      file: 'supabase/migrations/20261206000000_values_unpinned_rewrite.sql',
      sql: `
        DO $loop$
        DECLARE r record; s text;
        BEGIN
          FOR r IN SELECT * FROM (VALUES
            (1, 'smarter_private.fn_proof(uuid)', $a$old$a$, $a$new$a$)
          ) x(ord, sig, old_text, new_text) LOOP
            s := pg_get_functiondef(r.sig::regprocedure);
            EXECUTE replace(s, r.old_text, r.new_text);
          END LOOP;
        END $loop$;
      `,
    };
    expect(findPreimageCollisions([pinnedEarlier, valuesRewrite, laterPin])).toEqual([]);
  });

  it('a block that only reads the definition for an assertion still lets the collision be caught', () => {
    const readOnly = {
      file: 'supabase/migrations/20261206000000_reads_only.sql',
      sql: `
        DO $check$
        BEGIN
          IF position('x' in pg_get_functiondef('smarter_private.fn_proof(uuid)'::regprocedure)) = 0 THEN
            RAISE EXCEPTION 'missing';
          END IF;
        END $check$;
      `,
    };
    expect(findPreimageCollisions([pinnedEarlier, readOnly, laterPin])).toHaveLength(1);
  });

  it('flags a collision when an earlier VALUES substitution produces post-image Y != X', () => {
    const migrations = [
      {
        file: 'supabase/migrations/20261119181500_earlier.sql',
        sql: `
          DO $subs$
          BEGIN
            FOR r IN SELECT * FROM (VALUES
              ('public.fn_sample(uuid)', '${MD5_A}', '${MD5_B}', ARRAY[$o$old$o$], ARRAY[$n$new$n$])
            ) AS t(sig, pre_md5, post_md5, olds, news) LOOP NULL; END LOOP;
          END $subs$;
        `,
      },
      {
        file: 'supabase/migrations/20261120120000_stale_pin.sql',
        sql: `
          DO $subs$
          BEGIN
            FOR r IN SELECT * FROM (VALUES
              ('public.fn_sample(uuid)', '${MD5_A}', '${MD5_C}', ARRAY[$o$old$o$], ARRAY[$n$newer$n$])
            ) AS t(sig, pre_md5, post_md5, olds, news) LOOP NULL; END LOOP;
          END $subs$;
        `,
      },
    ];

    const collisions = findPreimageCollisions(migrations);
    expect(collisions).toHaveLength(1);
    expect(collisions[0]).toMatchObject({
      file: 'supabase/migrations/20261120120000_stale_pin.sql',
      signature: 'public.fn_sample(uuid)',
      expectedPreMd5: MD5_A,
      earlierFile: 'supabase/migrations/20261119181500_earlier.sql',
      earlierPostMd5: MD5_B,
    });
  });

  it('flags a collision when an earlier @live-proof / DO $post$ produces Y != X for a direct md5 pin', () => {
    const migrations = [
      {
        file: 'supabase/migrations/20261120010000_first.sql',
        sql: `
          -- @live-proof: (SELECT md5(pg_get_functiondef('public.fn_direct(uuid, timestamp with time zone)'::regprocedure)) = '${MD5_B}')
          DO $pins$
          BEGIN
            IF md5(pg_get_functiondef('public.fn_direct(uuid, timestamp with time zone)'::regprocedure))
                 IS DISTINCT FROM '${MD5_A}' THEN
              RAISE EXCEPTION 'pre-image drifted';
            END IF;
          END $pins$;
        `,
      },
      {
        file: 'supabase/migrations/20261120020000_second_stale.sql',
        sql: `
          DO $pins$
          BEGIN
            IF md5(pg_get_functiondef(to_regprocedure('public.fn_direct(uuid, timestamptz)')))
                 IS DISTINCT FROM '${MD5_A}' THEN
              RAISE EXCEPTION 'pre-image drifted';
            END IF;
          END $pins$;
        `,
      },
    ];

    const collisions = findPreimageCollisions(migrations);
    expect(collisions).toHaveLength(1);
    expect(collisions[0]).toMatchObject({
      file: 'supabase/migrations/20261120020000_second_stale.sql',
      expectedPreMd5: MD5_A,
      earlierFile: 'supabase/migrations/20261120010000_first.sql',
      earlierPostMd5: MD5_B,
    });
  });

  it('reads the catalog-row spelling of @live-proof (the newest image of a function wins)', () => {
    // 20261118024233 on main declares its result this way. Until 2026-11-22 the
    // analyzer skipped it, kept the older image as current, and refused a
    // correct later pin (PR #11775, incident 9408cfd4).
    const rowProof = (md5: string) =>
      `-- @live-proof: (SELECT md5(pg_get_functiondef(oid))='${md5}' AND prosecdef FROM pg_proc WHERE oid='public.fn_row(uuid,timestamptz)'::regprocedure)`;
    const pin = (md5: string) => `
      DO $before$
      BEGIN
        IF md5(pg_get_functiondef('public.fn_row(uuid,timestamptz)'::regprocedure)) <> '${md5}' THEN
          RAISE EXCEPTION 'changed';
        END IF;
      END
      $before$;`;
    const first = {
      file: 'supabase/migrations/20261118010000_first.sql',
      sql: `-- @live-proof: (SELECT md5(pg_get_functiondef('public.fn_row(uuid,timestamptz)'::regprocedure)) = '${MD5_A}')`,
    };
    const second = {
      file: 'supabase/migrations/20261118020000_second.sql',
      sql: rowProof(MD5_B) + pin(MD5_A),
    };

    expect(
      findPreimageCollisions([
        first,
        second,
        {
          file: 'supabase/migrations/20261122010000_current.sql',
          sql: rowProof(MD5_C) + pin(MD5_B),
        },
      ])
    ).toEqual([]);

    const stale = findPreimageCollisions([
      first,
      second,
      { file: 'supabase/migrations/20261122010000_stale.sql', sql: pin(MD5_A) },
    ]);
    expect(stale).toHaveLength(1);
    expect(stale[0]).toMatchObject({
      expectedPreMd5: MD5_A,
      earlierFile: 'supabase/migrations/20261118020000_second.sql',
      earlierPostMd5: MD5_B,
    });
  });

  it('passes clean chaining when the later migration pins post-image Y from the earlier migration', () => {
    const migrations = [
      {
        file: 'supabase/migrations/20261120010000_first.sql',
        sql: `
          DO $subs$
          BEGIN
            FOR r IN SELECT * FROM (VALUES
              ('public.fn_chained(uuid)', '${MD5_A}', '${MD5_B}', ARRAY[$o$a$o$], ARRAY[$n$b$n$])
            ) AS t(sig, pre_md5, post_md5, olds, news) LOOP NULL; END LOOP;
          END $subs$;
        `,
      },
      {
        file: 'supabase/migrations/20261120020000_second_chained.sql',
        sql: `
          DO $subs$
          BEGIN
            FOR r IN SELECT * FROM (VALUES
              ('public.fn_chained(uuid)', '${MD5_B}', '${MD5_C}', ARRAY[$o$b$o$], ARRAY[$n$c$n$])
            ) AS t(sig, pre_md5, post_md5, olds, news) LOOP NULL; END LOOP;
          END $subs$;
        `,
      },
    ];

    expect(findPreimageCollisions(migrations)).toEqual([]);
  });

  it('passes when the later migration explicitly accepts Y via NOT IN (...)', () => {
    const migrations = [
      {
        file: 'supabase/migrations/20261120010000_first.sql',
        sql: `
          -- @live-proof: md5(pg_get_functiondef('public.fn_multi(uuid)'::regprocedure)) = '${MD5_B}'
          SELECT 1;
        `,
      },
      {
        file: 'supabase/migrations/20261120020000_accepts_both.sql',
        sql: `
          DO $pins$
          BEGIN
            IF md5(pg_get_functiondef('public.fn_multi(uuid)'::regprocedure))
                 NOT IN ('${MD5_A}', '${MD5_B}') THEN
              RAISE EXCEPTION 'pre-image drifted';
            END IF;
          END $pins$;
        `,
      },
    ];

    expect(findPreimageCollisions(migrations)).toEqual([]);
  });

  it('normalizes regprocedure type aliases and checks timestamp boundary >= 20261120000000', () => {
    expect(PREIMAGE_COLLISION_CHECKED_FROM).toBe('20261120000000');
    expect(isPreimageCollisionChecked('20261119235959_old.sql')).toBe(false);
    expect(isPreimageCollisionChecked('20261120000000_new.sql')).toBe(true);
    expect(normalizeSignature('public.fn_x(uuid, timestamptz, int4)')).toBe(
      normalizeSignature('public.fn_x(uuid, timestamp with time zone, integer)')
    );
  });

  it('clears a stale post-image when an intervening migration redefines the function without pinning a new post-image', () => {
    const migrations = [
      {
        file: 'supabase/migrations/20261119100000_pinned.sql',
        sql: `-- @live-proof: md5(pg_get_functiondef('public.fn_redef(date)'::regprocedure)) = '${MD5_A}'`,
      },
      {
        file: 'supabase/migrations/20261119173316_unpinned_redef.sql',
        sql: `CREATE OR REPLACE FUNCTION public.fn_redef(p_day date) RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN RETURN '{}'::jsonb; END; $$;`,
      },
      {
        file: 'supabase/migrations/20261124152017_later_live_pin.sql',
        sql: `
          DO $pins$
          BEGIN
            IF md5(pg_get_functiondef('public.fn_redef(date)'::regprocedure)) IS DISTINCT FROM '${MD5_B}' THEN
              RAISE EXCEPTION 'pre-image drifted';
            END IF;
          END $pins$;
        `,
      },
    ];

    expect(findPreimageCollisions(migrations)).toEqual([]);
  });

  it('clears a stale post-image when an intervening migration runs ALTER FUNCTION SET/RESET without pinning a new post-image', () => {
    const migrations = [
      {
        file: 'supabase/migrations/20261119100000_pinned.sql',
        sql: `-- @live-proof: md5(pg_get_functiondef('public.fn_alter_cfg()'::regprocedure)) = '${MD5_A}'`,
      },
      {
        file: 'supabase/migrations/20261215144351_alter_work_mem.sql',
        sql: `ALTER FUNCTION public.fn_alter_cfg() SET work_mem = '64MB';`,
      },
      {
        file: 'supabase/migrations/20261216225331_later_live_pin.sql',
        sql: `
          DO $pins$
          BEGIN
            IF md5(pg_get_functiondef('public.fn_alter_cfg()'::regprocedure)) IS DISTINCT FROM '${MD5_B}' THEN
              RAISE EXCEPTION 'pre-image drifted';
            END IF;
          END $pins$;
        `,
      },
    ];

    expect(findPreimageCollisions(migrations)).toEqual([]);
  });

  it('forgets exactly the image a VALUES loop rewrites by bare name, and nothing else', () => {
    const [known, other, live] = ['a', 'b', 'c'].map((c) => c.repeat(32));
    const proof = (fn: string, md5: string) =>
      `-- @live-proof: md5(pg_get_functiondef('public.${fn}(uuid)'::regprocedure)) = '${md5}'\n`;
    const pin = (fn: string, md5: string) =>
      `DO $pre$ BEGIN IF md5(pg_get_functiondef('public.${fn}(uuid)'::regprocedure)) IS DISTINCT FROM '${md5}' THEN RAISE EXCEPTION 'pre-image drifted'; END IF; END $pre$;`;
    const rewrite = (
      preimage: string
    ) => `DO $migration$ DECLARE item record; original text; revised text; BEGIN
      FOR item IN SELECT * FROM (VALUES ('fn_list', '${preimage}', 'x', 'y')) AS edits(name,preimage,needle,replacement) LOOP
        SELECT pg_get_functiondef(oid) INTO STRICT original FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname=item.name;
        IF md5(original)<>item.preimage THEN RAISE EXCEPTION 'changed: %',item.name; END IF;
        revised:=original;
        revised:=replace(revised,item.needle,item.replacement);
        EXECUTE revised;
      END LOOP; END; $migration$;`;
    const found = (middle: string, fn = 'fn_list') =>
      findPreimageCollisions([
        { file: '20261121000000_first.sql', sql: proof(fn, known) },
        { file: '20261122000000_rewrite.sql', sql: middle },
        { file: '20261123000000_later.sql', sql: pin(fn, live) },
      ]).length;
    expect(found('SELECT 1;')).toBe(1);
    expect(found(rewrite(known))).toBe(0);
    // Another image, another function, or a loop that only checks: the collision is still reported.
    expect(found(rewrite(other))).toBe(1);
    expect(found(rewrite(known), 'fn_other')).toBe(1);
    expect(found(rewrite(known).replace('EXECUTE revised;', ''))).toBe(1);
  });

  it('preserves collision tracking on sibling overloads when a different overload is redefined unpinned', () => {
    const migrations = [
      {
        file: 'supabase/migrations/20261119100000_pinned_overload_1.sql',
        sql: `-- @live-proof: md5(pg_get_functiondef('public.fn_overloaded(uuid)'::regprocedure)) = '${MD5_B}'`,
      },
      {
        file: 'supabase/migrations/20261119173316_unpinned_overload_2.sql',
        sql: `CREATE OR REPLACE FUNCTION public.fn_overloaded(p_id uuid, p_note text DEFAULT 'a,b', OUT o_ok boolean) RETURNS boolean LANGUAGE plpgsql AS $$ BEGIN o_ok := true; END; $$;`,
      },
      {
        file: 'supabase/migrations/20261124152017_stale_overload_1.sql',
        sql: `
          DO $pins$
          BEGIN
            IF md5(pg_get_functiondef('public.fn_overloaded(uuid)'::regprocedure)) IS DISTINCT FROM '${MD5_A}' THEN
              RAISE EXCEPTION 'pre-image drifted';
            END IF;
          END $pins$;
        `,
      },
    ];

    const collisions = findPreimageCollisions(migrations);
    expect(collisions).toHaveLength(1);
    expect(collisions[0]).toMatchObject({
      signature: 'public.fn_overloaded(uuid)',
      expectedPreMd5: MD5_A,
      earlierPostMd5: MD5_B,
    });
  });

  it('all existing migrations >= 20261120000000 in supabase/migrations have zero pre-image collisions', () => {
    const { checkedCount, collisions } = checkMigrationsDir(MIGRATIONS_DIR);
    expect(checkedCount).toBeGreaterThan(0);
    expect(collisions).toEqual([]);
  });

  it('F8-1: comment-like tokens inside string literals or nested dollar-quotes never swallow subsequent MD5 pins', () => {
    const migrations = [
      {
        file: 'supabase/migrations/20261120010000_first.sql',
        sql: `-- @live-proof: md5(pg_get_functiondef('public.fn_str(uuid)'::regprocedure)) = '${MD5_B}'`,
      },
      {
        file: 'supabase/migrations/20261120020000_stale_after_string_comment.sql',
        sql: `
          DO $pins$
          DECLARE
            v_note text := 'http://example.com /* unclosed block comment token in string';
            v_tpl text := $inner$ /* another unclosed block comment inside dollar quote $inner$;
          BEGIN
            IF md5(pg_get_functiondef('public.fn_str(uuid)'::regprocedure)) IS DISTINCT FROM '${MD5_A}' THEN
              RAISE EXCEPTION 'pre-image drifted';
            END IF;
          END $pins$;
        `,
      },
    ];
    const collisions = findPreimageCollisions(migrations);
    expect(collisions).toHaveLength(1);
    expect(collisions[0]).toMatchObject({
      expectedPreMd5: MD5_A,
      earlierPostMd5: MD5_B,
    });
  });

  it('F8-2: normalizes int, float4, decimal, and bare timestamp/time PG type aliases', () => {
    expect(normalizeSignature('public.fn_alias(int, float4, decimal, timestamp, time)')).toBe(
      normalizeSignature(
        'public.fn_alias(integer, real, numeric, timestamp without time zone, time without time zone)'
      )
    );
    const migrations = [
      {
        file: 'supabase/migrations/20261120010000_first.sql',
        sql: `-- @live-proof: md5(pg_get_functiondef('public.fn_alias(integer, real, numeric, timestamp without time zone, time without time zone)'::regprocedure)) = '${MD5_B}'`,
      },
      {
        file: 'supabase/migrations/20261120020000_alias_stale.sql',
        sql: `
          DO $pins$
          BEGIN
            IF md5(pg_get_functiondef('public.fn_alias(int, float4, decimal, timestamp, time)'::regprocedure)) IS DISTINCT FROM '${MD5_A}' THEN
              RAISE EXCEPTION 'pre-image drifted';
            END IF;
          END $pins$;
        `,
      },
    ];
    expect(findPreimageCollisions(migrations)).toHaveLength(1);
  });

  it('F8-3: in-place DO rewrite does NOT wipe read-only md5(pg_get_functiondef) dependency pins and handles lowercase do blocks', () => {
    const migrations = [
      {
        file: 'supabase/migrations/20261120010000_dep_pinned.sql',
        sql: `-- @live-proof: md5(pg_get_functiondef('public.fn_dep(uuid)'::regprocedure)) = '${MD5_B}'`,
      },
      {
        file: 'supabase/migrations/20261120020000_target_pinned.sql',
        sql: `-- @live-proof: md5(pg_get_functiondef('public.fn_target(uuid)'::regprocedure)) = '${MD5_B}'`,
      },
      {
        file: 'supabase/migrations/20261120030000_rewrite_target_check_dep.sql',
        sql: `
          do $patch$
          DECLARE
            v_def text;
          BEGIN
            IF md5(pg_get_functiondef('public.fn_dep(uuid)'::regprocedure)) IS DISTINCT FROM '${MD5_B}' THEN
              RAISE EXCEPTION 'dep drifted';
            END IF;
            v_def := pg_get_functiondef('public.fn_target(uuid)'::regprocedure);
            v_def := replace(v_def, 'a', 'b');
            EXECUTE v_def;
          END $patch$;
        `,
      },
      {
        file: 'supabase/migrations/20261120040000_stale_dep_and_fresh_target.sql',
        sql: `
          DO $pins$
          BEGIN
            IF md5(pg_get_functiondef('public.fn_dep(uuid)'::regprocedure)) IS DISTINCT FROM '${MD5_A}' THEN
              RAISE EXCEPTION 'dep pre-image drifted';
            END IF;
            IF md5(pg_get_functiondef('public.fn_target(uuid)'::regprocedure)) IS DISTINCT FROM '${MD5_C}' THEN
              RAISE EXCEPTION 'target pre-image drifted';
            END IF;
          END $pins$;
        `,
      },
    ];
    const collisions = findPreimageCollisions(migrations);
    // fn_target was rewritten unpinned (lowercase `do`) -> no false collision on fn_target;
    // fn_dep was only read via md5(pg_get_functiondef(...)) -> its collision MUST still be caught!
    expect(collisions).toHaveLength(1);
    expect(collisions[0]).toMatchObject({
      signature: 'public.fn_dep(uuid)',
      expectedPreMd5: MD5_A,
      earlierPostMd5: MD5_B,
    });
  });

  it('F8-4: isPostImageAssertionContext matches exact overload signature and actual enclosing DO block (not closed earlier DO $post$)', () => {
    const migrations = [
      {
        file: 'supabase/migrations/20261120010000_overload_pinned.sql',
        sql: `-- @live-proof: md5(pg_get_functiondef('public.fn_ov(uuid, integer)'::regprocedure)) = '${MD5_B}'`,
      },
      {
        file: 'supabase/migrations/20261120020000_sibling_create_and_closed_post_block.sql',
        sql: `
          CREATE OR REPLACE FUNCTION public.fn_ov(p_id uuid) RETURNS void LANGUAGE sql AS $$ SELECT; $$;
          DO $post_ov$
          BEGIN
            IF md5(pg_get_functiondef('public.fn_ov(uuid)'::regprocedure)) IS DISTINCT FROM '${MD5_C}' THEN
              RAISE EXCEPTION 'post-image drifted';
            END IF;
          END $post_ov$;
          DO $check$
          BEGIN
            IF md5(pg_get_functiondef('public.fn_ov(uuid, integer)'::regprocedure)) IS DISTINCT FROM '${MD5_A}' THEN
              RAISE EXCEPTION 'pre-image drifted';
            END IF;
          END $check$;
        `,
      },
    ];
    const collisions = findPreimageCollisions(migrations);
    expect(collisions).toHaveLength(1);
    expect(collisions[0]).toMatchObject({
      signature: 'public.fn_ov(uuid, integer)',
      expectedPreMd5: MD5_A,
      earlierPostMd5: MD5_B,
    });
  });

  it('F8-5: detects 3-column / ordinal-prefixed VALUES tuples and single-hop variable-bound MD5 pins', () => {
    const migrations = [
      {
        file: 'supabase/migrations/20261120010000_ordinal_tuple.sql',
        sql: `
          DO $subs$
          BEGIN
            FOR r IN SELECT * FROM (VALUES
              (1, 'public.fn_flex(uuid)', '${MD5_A}', '${MD5_B}'),
              ('public.fn_three(uuid)', '${MD5_A}', '${MD5_B}')
            ) AS t(sig, pre_md5, post_md5) LOOP NULL; END LOOP;
          END $subs$;
        `,
      },
      {
        file: 'supabase/migrations/20261120020000_var_bound_stale.sql',
        sql: `
          DO $guard$
          DECLARE
            v_fn regprocedure := 'public.fn_flex(uuid)'::regprocedure;
            v_actual text := md5(pg_get_functiondef('public.fn_three(uuid)'::regprocedure));
          BEGIN
            IF md5(pg_get_functiondef(v_fn)) IS DISTINCT FROM '${MD5_A}' THEN
              RAISE EXCEPTION 'flex pre-image drifted';
            END IF;
            IF v_actual IS DISTINCT FROM '${MD5_A}' THEN
              RAISE EXCEPTION 'three pre-image drifted';
            END IF;
          END $guard$;
        `,
      },
    ];
    const collisions = findPreimageCollisions(migrations);
    expect(collisions).toHaveLength(2);
    expect(collisions.map((c) => c.signature).sort()).toEqual([
      'public.fn_flex(uuid)',
      'public.fn_three(uuid)',
    ]);
  });

  it('F8-6: earlier migrations (< 20261120000000) contribute recordedPostImages to collision tracking', () => {
    const collisions = findPreimageCollisions([
      {
        file: 'supabase/migrations/20261115000000_recorded_earlier.sql',
        sql: `-- recorded migration without in-file post-image comment\nSELECT 1;`,
        recordedPostImages: [
          {
            sig: 'public.fn_recorded_early(uuid)',
            normalizedSig: 'public.fn_recorded_early(uuid)',
            md5: MD5_B,
            line: 0,
            kind: 'recorded-manifest',
          },
        ],
      },
      {
        file: 'supabase/migrations/20261120010000_stale_pin.sql',
        sql: `
          DO $pins$
          BEGIN
            IF md5(pg_get_functiondef('public.fn_recorded_early(uuid)'::regprocedure)) IS DISTINCT FROM '${MD5_A}' THEN
              RAISE EXCEPTION 'pre-image drifted';
            END IF;
          END $pins$;
        `,
      },
    ]);
    expect(collisions).toHaveLength(1);
    expect(collisions[0]).toMatchObject({
      signature: 'public.fn_recorded_early(uuid)',
      expectedPreMd5: MD5_A,
      earlierPostMd5: MD5_B,
      earlierFile: 'supabase/migrations/20261115000000_recorded_earlier.sql',
    });
  });

  it('F8-7: extracts single-MD5 VALUES tuples inside DO $postimage$ and DO $preimage$ verification loops', () => {
    const migrations = [
      {
        file: 'supabase/migrations/20261120010000_values_postimage.sql',
        sql: `
          CREATE OR REPLACE FUNCTION public.fn_val_post(p_id uuid) RETURNS void LANGUAGE sql AS $$ SELECT; $$;
          DO $postimage$
          DECLARE
            v_row record;
            v_actual text;
          BEGIN
            FOR v_row IN
              SELECT * FROM (VALUES
                ('public.fn_val_post(uuid)', '${MD5_B}', true)
              ) AS t(sig, expected_md5, expected_secdef)
            LOOP
              SELECT md5(pg_get_functiondef(v_row.sig::regprocedure)) INTO v_actual;
              IF v_actual IS DISTINCT FROM v_row.expected_md5 THEN
                RAISE EXCEPTION 'POSTIMAGE_MISMATCH %', v_row.sig;
              END IF;
            END LOOP;
          END $postimage$;
        `,
      },
      {
        file: 'supabase/migrations/20261120020000_values_preimage_stale.sql',
        sql: `
          DO $preimage$
          DECLARE
            v_row record;
          BEGIN
            FOR v_row IN
              SELECT * FROM (VALUES
                ('public.fn_val_post(uuid)', '${MD5_A}')
              ) AS t(sig, expected_md5)
            LOOP
              IF md5(pg_get_functiondef(v_row.sig::regprocedure)) IS DISTINCT FROM v_row.expected_md5 THEN
                RAISE EXCEPTION 'PREIMAGE_MISMATCH %', v_row.sig;
              END IF;
            END LOOP;
          END $preimage$;
        `,
      },
    ];
    const firstPins = extractMigrationMd5Pins(migrations[0].sql);
    expect(firstPins.postImages).toHaveLength(1);
    expect(firstPins.postImages[0]).toMatchObject({
      normalizedSig: 'public.fn_val_post(uuid)',
      md5: MD5_B,
      kind: 'values-single-post',
    });

    const collisions = findPreimageCollisions(migrations);
    expect(collisions).toHaveLength(1);
    expect(collisions[0]).toMatchObject({
      signature: 'public.fn_val_post(uuid)',
      expectedPreMd5: MD5_A,
      earlierPostMd5: MD5_B,
    });
  });

  it('F8-8: recognizes unchanged-dependency post-assertion in a later DO block without excusing a modified function', () => {
    const unchangedSql = `
      DO $preimage$
      BEGIN
        IF md5(pg_get_functiondef('public.fn_dep_ov(uuid)'::regprocedure)) IS DISTINCT FROM '${MD5_A}' THEN
          RAISE EXCEPTION 'dep_changed';
        END IF;
      END $preimage$;
      CREATE OR REPLACE FUNCTION public.fn_dep_ov(p_id uuid, p_extra text) RETURNS void LANGUAGE sql AS $$ SELECT; $$;
      DO $contract_proof$
      BEGIN
        IF md5(pg_get_functiondef('public.fn_dep_ov(uuid)'::regprocedure)) IS DISTINCT FROM '${MD5_A}' THEN
          RAISE EXCEPTION 'legacy_dep_body_changed';
        END IF;
      END $contract_proof$;
    `;
    const unchangedPins = extractMigrationMd5Pins(unchangedSql);
    expect(unchangedPins.preImages).toHaveLength(1);
    expect(unchangedPins.postImages).toHaveLength(1);
    expect(unchangedPins.postImages[0]).toMatchObject({
      normalizedSig: 'public.fn_dep_ov(uuid)',
      md5: MD5_A,
      kind: 'unchanged-post-assertion',
    });

    // Negative check: when the SAME overload IS redefined AFTER two identical pre-image checks,
    // neither pre-image check may be misclassified as a post-image declaration.
    const modifiedSql = `
      DO $pre1$
      BEGIN
        IF md5(pg_get_functiondef('public.fn_mod(uuid)'::regprocedure)) IS DISTINCT FROM '${MD5_A}' THEN
          RAISE EXCEPTION 'pre1';
        END IF;
      END $pre1$;
      DO $pre2$
      BEGIN
        IF md5(pg_get_functiondef('public.fn_mod(uuid)'::regprocedure)) IS DISTINCT FROM '${MD5_A}' THEN
          RAISE EXCEPTION 'pre2';
        END IF;
      END $pre2$;
      CREATE OR REPLACE FUNCTION public.fn_mod(p_id uuid) RETURNS void LANGUAGE sql AS $$ SELECT; $$;
    `;
    const modifiedPins = extractMigrationMd5Pins(modifiedSql);
    expect(modifiedPins.preImages).toHaveLength(2);
    expect(modifiedPins.postImages).toHaveLength(0);
  });
});
