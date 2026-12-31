import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A finished tournament is not paged to the owner as frozen.
 *
 * At 01:57 Chicago on 2026-12-31 the owner was paged "Tournament Is Frozen" for
 * PLO4 Heads-Up 2 (f632cb4e), which had completed and paid six minutes earlier;
 * three more finished heads-up Sit & Gos were paged the same way. The engine's
 * bust wait was never ended when an event finished (fixed at the source in pull
 * request #15394), and the owner page route never asked whether the tournament
 * it named was still being played. Migration 20261231081458 makes the route
 * read the status: a COMPLETED or CANCELLED tournament sends nothing and leaves
 * the page state untouched; a running or unreadable one pages as before. A
 * later full redefinition of the route that drops the status read is refused.
 *
 * Registry: docs/laws.d/tests-a-finished-tournament-is-not-paged-as-frozen.md
 */
const dir = resolve(__dirname, '..', 'supabase/migrations');
const VERSION = '20261231081458';
const MARK = 'A_FINISHED_TOURNAMENT_IS_NOT_FROZEN_20261231';
const files = readdirSync(dir)
  .filter((f) => f.endsWith('.sql'))
  .sort();
const file = files.find((f) => f.startsWith(VERSION));
const sql = file ? readFileSync(resolve(dir, file), 'utf8') : '';
const later = files
  .filter((f) => f.slice(0, 14) > VERSION)
  .map((f) => [f, readFileSync(resolve(dir, f), 'utf8')] as const);

describe('a finished tournament is not paged as frozen', () => {
  it('is one transaction, pinned to the body it patches, with live proofs', () => {
    expect(file).toBeDefined();
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(sql.trim().endsWith('COMMIT;')).toBe(true);
    expect(sql).toMatch(
      /^-- @replaces-md5: public\.fn_ca_a_real_alert_reaches_the_owner\(\)=[0-9a-f]{32}$/m
    );
    expect(sql).toContain(
      `-- @live-proof: strpos(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure), '${MARK}') > 0`
    );
    expect(sql).toContain('anchor did not match exactly once');
    expect(sql).not.toMatch(/[\u2013\u2014]/);
  });

  it('reads the status before anything is sent or written, for a well-formed id only', () => {
    const rule = sql.slice(sql.indexOf('$rule$'), sql.lastIndexOf('$rule$'));
    expect(rule).toContain(MARK);
    expect(rule).toMatch(
      /WHERE t\.id = v_tournament_id::uuid\s+AND t\.status IN \('COMPLETED', 'CANCELLED'\)\s+\) THEN\s+RETURN NULL;/
    );
    // It is patched in right after the id is proved well formed, ahead of the
    // club read and of the page state: nothing is sent and nothing is held back.
    expect(sql).toMatch(
      /c_old constant text := E' {4}-- itself stays recorded for the agents\.\\n {4}IF v_tournament_id ~\* ''\^\[0-9a-f\]\{8\}/
    );
    expect(sql).toContain('replace(v_page, c_old, c_old || $rule$');
    // RUNNING and REGISTERING are never named: only a finished event is held.
    expect(rule).not.toMatch(/RUNNING|REGISTERING/);
  });

  it('replays the 2026-12-31 page before COMMIT, keeps an unreadable tournament paging, and unwinds', () => {
    const probe = sql.slice(sql.indexOf('DO $probe$'));
    expect(probe).toContain("ARRAY['COMPLETED', 'CANCELLED']");
    expect(probe).toContain("'TournamentBustsNotRecorded', 'firing', 'critical'");
    expect(probe).toMatch(/a % tournament was paged as frozen/);
    expect(probe).toMatch(/a frozen tournament that cannot be read no longer pages/);
    expect(probe).toMatch(/RAISE EXCEPTION 'probe-unwind'/);
    expect(probe).toMatch(/post-image is not the patched body/);
  });

  it('is never dropped by a later full redefinition', () => {
    for (const [name, text] of later) {
      if (/CREATE OR REPLACE FUNCTION public\.fn_ca_a_real_alert_reaches_the_owner\(/.test(text))
        expect(
          text,
          `${name} redefines the owner page route and a finished tournament would page as frozen again`
        ).toContain(MARK);
    }
  });
});
