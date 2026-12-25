import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../..');
const MIGRATION_PATH = resolve(
  ROOT,
  'supabase/migrations/20261216201603_add_fn_tournament_hud_summary.sql'
);
const MANIFEST_FRAGMENT_PATH = resolve(
  ROOT,
  'scripts/ci/schema-manifest.d/tournament-hud-summary-rpc.json'
);

describe('Item #13b migration contract: public.fn_tournament_hud_summary(uuid, integer)', () => {
  const sql = readFileSync(MIGRATION_PATH, 'utf8');
  const fragment = JSON.parse(readFileSync(MANIFEST_FRAGMENT_PATH, 'utf8')) as {
    _owner?: string;
    functions?: string[];
  };

  it('enforces SECURITY DEFINER, search_path, statement/lock timeouts, roster ACL, unspoofable auth.uid(), and closed-player masking', () => {
    expect(sql).toMatch(/^-- @live-proof: .*public\.fn_tournament_hud_summary\(uuid,integer\)/m);
    expect(sql).toMatch(/^\s*BEGIN;\s*$/m);
    expect(sql).toMatch(/SET LOCAL lock_timeout = '2s';/);
    expect(sql).toMatch(/SET LOCAL statement_timeout = '8s';/);
    expect(sql).toMatch(/SECURITY DEFINER/);
    expect(sql).toMatch(/SET search_path TO 'public', 'pg_temp'/);
    expect(sql).toMatch(/SET statement_timeout TO '3s'/);
    expect(sql).toMatch(/v_actor uuid := auth\.uid\(\);/);
    expect(sql).not.toMatch(/p_user_id/i);
    expect(sql).toMatch(/public\.fn_ca_can_read_tournament_roster\(p_tournament_id\)/);
    expect(sql).toMatch(/public\.ca_closed_player_labels/);
    expect(sql).toMatch(/SUM\(r\.stack::numeric\)/);
    expect(sql).toMatch(/ORDER BY tr\.stack DESC, tr\.id ASC/);
    expect(sql).toMatch(
      /REVOKE ALL ON FUNCTION public\.fn_tournament_hud_summary\(uuid, integer\) FROM PUBLIC, anon;/
    );
    expect(sql).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.fn_tournament_hud_summary\(uuid, integer\) TO authenticated, service_role;/
    );
    expect(sql).toMatch(/-- @probe-for: public\.fn_tournament_hud_summary/);
    expect(sql).toMatch(/DO \$probe\$/);
    expect(sql).toMatch(/RAISE EXCEPTION 'probe-unwind';/);
    // Nothing after COMMIT; (not even a comment)
    expect(sql.trimEnd()).toMatch(/COMMIT;$/);
    // Zero banned Unicode dashes
    expect(sql).not.toMatch(/[\u2012\u2013\u2014\u2015]/);
  });

  it('declares fn_tournament_hud_summary in a dedicated schema-manifest.d fragment', () => {
    expect(fragment._owner).toBeTruthy();
    expect(fragment.functions).toEqual(['fn_tournament_hud_summary']);
  });
});
