import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = 'supabase/migrations';
const WAVE4_VERSION = '20261215144104';

describe('union_overseer_read RLS stays set-based on club_members and agents (Wave 4 hardening)', () => {
  it('defines fn_viewer_overseen_club_ids with explicit grants and never reverts union_overseer_read to per-row fn_union_oversees_club', () => {
    const files = readdirSync(DIR)
      .filter((f) => f.endsWith('.sql') && f.slice(0, 14) >= WAVE4_VERSION)
      .sort()
      .map((file) => ({ file, sql: readFileSync(join(DIR, file), 'utf8') }));

    const fnHits = files.filter((m) =>
      /create\s+or\s+replace\s+function\s+public\.fn_viewer_overseen_club_ids\s*\(/i.test(m.sql)
    );
    expect(fnHits.length).toBeGreaterThan(0);
    const latestFn = fnHits[fnHits.length - 1];
    expect(latestFn.sql).toContain('auth.uid()');
    expect(latestFn.sql).toMatch(
      /REVOKE ALL ON FUNCTION public\.fn_viewer_overseen_club_ids\(\) FROM PUBLIC, anon/i
    );
    expect(latestFn.sql).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.fn_viewer_overseen_club_ids\(\) TO authenticated, service_role/i
    );

    for (const mig of files) {
      const codeOnly = mig.sql.replace(/--[^\n]*/g, '');
      const touchesTarget =
        /(?:CREATE|ALTER)\s+POLICY\s+"?union_overseer_read"?\s+ON\s+(?:public\.)?(?:club_members|agents)\b/i.test(
          codeOnly
        );
      if (!touchesTarget) continue;
      expect(
        codeOnly,
        `${mig.file} must not revert union_overseer_read to per-row fn_union_oversees_club`
      ).not.toMatch(/\bfn_union_oversees_club\s*\(/i);
      expect(codeOnly, `${mig.file} must use fn_viewer_overseen_club_ids`).toContain(
        'fn_viewer_overseen_club_ids'
      );
    }
  });
});
