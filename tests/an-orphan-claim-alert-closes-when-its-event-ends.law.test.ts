import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * An orphan claim alert closes when its event ends.
 *
 * The engine raises a critical financial alert with source
 * GameServer.tournament_orphan_claim_exhausted when a RUNNING tournament has
 * no engine lease row and the leader's claim failed five times. Nothing closed
 * it: CLASS 5 of fn_resolve_settled_financial_alerts, which closes tournament
 * liveness alarms once the event is COMPLETED or CANCELLED or has recovered,
 * listed only two other sources. On 2026-12-31 one such alert was still open
 * and critical for the Nightly 35K hours after that tournament had COMPLETED.
 * Migration 20261231082549 adds the source to both CLASS 5 predicates: it
 * closes when the tournament is finished, or when the tournament is held by a
 * live engine lease AND a hand has been committed since the alert. A later
 * full redefinition of the resolver that drops it is refused here.
 *
 * Registry: docs/laws.d/tests-an-orphan-claim-alert-closes-when-its-event-ends.md
 */
const dir = resolve(__dirname, '..', 'supabase/migrations');
const VERSION = '20261231082549';
const SOURCE = 'GameServer.tournament_orphan_claim_exhausted';
const MARKER = 'AN_ORPHAN_CLAIM_ALERT_CLOSES_WHEN_ITS_EVENT_ENDS_20261231';
const SIGNATURE = 'public.fn_resolve_settled_financial_alerts(boolean,integer)';
const files = readdirSync(dir)
  .filter((f) => f.endsWith('.sql'))
  .sort();
const file = files.find((f) => f.startsWith(VERSION));
const sql = file ? readFileSync(resolve(dir, file), 'utf8') : '';
const later = files
  .filter((f) => f.slice(0, 14) > VERSION)
  .map((f) => [f, readFileSync(resolve(dir, f), 'utf8')] as const);
const patch = sql.slice(sql.indexOf('DO $patch$'), sql.indexOf('$patch$;'));
const constant = (name: string) => {
  const m = new RegExp(`${name} constant text := \\$a\\$([\\s\\S]*?)\\$a\\$;`).exec(patch);
  return m ? m[1] : '';
};

describe('an orphan claim alert closes when its event ends', () => {
  it('is one transaction, pinned to the body it patches, with live proofs', () => {
    expect(file).toBeDefined();
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(sql.trim().endsWith('COMMIT;')).toBe(true);
    expect(sql).toMatch(/^SET LOCAL lock_timeout = '2s';$/m);
    expect(sql).toMatch(/^SET LOCAL statement_timeout = '8s';$/m);
    expect(sql).toMatch(
      /^-- @replaces-md5: public\.fn_resolve_settled_financial_alerts\(boolean,integer\)=[0-9a-f]{32}$/m
    );
    const pinned = /^-- @replaces-md5: [^=]+=([0-9a-f]{32})$/m.exec(sql)![1];
    // The same pre-image is checked inside the transaction before anything is patched.
    expect(sql).toContain(
      `IF md5(pg_get_functiondef('${SIGNATURE}'::regprocedure)) IS DISTINCT FROM '${pinned}' THEN`
    );
    expect(sql).toMatch(/pre-image drift/);
    expect(sql).toMatch(/post-image mismatch/);
    expect(sql).toMatch(
      new RegExp(
        `\\('public\\.fn_resolve_settled_financial_alerts\\(boolean,integer\\)', '${pinned}', '[0-9a-f]{32}'\\)`
      )
    );
    expect(sql.match(/^-- @live-proof: /gm)!.length).toBeGreaterThanOrEqual(3);
    expect(sql).toContain(
      `-- @live-proof: strpos(pg_get_functiondef('${SIGNATURE}'::regprocedure), '${MARKER}') > 0`
    );
    expect(sql).toContain('anchor did not match exactly once');
    expect(sql).not.toMatch(/[\u2013\u2014]/);
    // No table DDL: one function body is patched and nothing else.
    expect(sql).not.toMatch(/^\s*(ALTER|CREATE|DROP)\s+(TABLE|INDEX|TRIGGER)/im);
  });

  it('names the source in both CLASS 5 predicates, the preview and the UPDATE', () => {
    const list = constant('c_list_new');
    expect(list).toContain("'Tournament.table_admission_failing'");
    expect(list).toContain("'GameServer.tournament_dark_after_rebuild'");
    expect(list).toContain(`'${SOURCE}'`);
    // The preview SELECT and the UPDATE each get the new list and the new condition.
    expect(patch).toContain(
      'v_def := replace(v_def, c_preview_head || c_list, c_preview_head || c_list_new);'
    );
    expect(patch).toContain(
      'v_def := replace(v_def, c_update_head || c_list, c_update_head || c_list_new);'
    );
    expect(patch).toContain(
      'v_def := replace(v_def, c_tail || c_preview_foot, c_tail_new || c_preview_foot);'
    );
    expect(patch).toContain(
      'v_def := replace(v_def, c_tail || c_update_foot, c_tail_new || c_update_foot);'
    );
    // Every anchor is counted before anything is replaced.
    for (const anchor of [
      'c_preview_head || c_list,',
      'c_update_head || c_list,',
      'c_tail || c_preview_foot,',
      'c_tail || c_update_foot,',
      'c_text_old,',
      'c_note_old',
    ])
      expect(patch).toContain(`    ${anchor}\n`);
    expect(patch).toMatch(
      /IF \(length\(v_def\) - length\(replace\(v_def, v_anchor, ''\)\)\) \/ length\(v_anchor\) <> 1 THEN/
    );
    // Installed, the source stands five times: two lists, two conditions, one resolution text.
    expect(sql).toMatch(/length\('''GameServer\.tournament_orphan_claim_exhausted'''\) = 5$/m);
  });

  it('closes on a live lease AND a hand since the alert, never on one of them alone', () => {
    const rule = constant('c_tail_new');
    expect(rule).toContain(`OR (a.source = '${SOURCE}'`);
    expect(rule).toMatch(
      /FROM public\.engine_tournament_leases l\s+WHERE l\.tournament_id = t\.id\s+AND l\.heartbeat_at >= clock_timestamp\(\)\s+- make_interval\(secs => public\.fn_engine_lease_stale_seconds\(\)\)\)/
    );
    expect(rule).toMatch(
      /AND EXISTS \(\s+SELECT 1 FROM public\.tables tb\s+JOIN public\.hand_atomic_commits c ON c\.table_id = tb\.id\s+WHERE tb\.tournament_id = t\.id\s+AND c\.committed_at > a\.created_at\)\)/
    );
    // Both halves sit inside the one branch for this source.
    const branch = rule.slice(rule.indexOf(`OR (a.source = '${SOURCE}'`));
    expect(branch.match(/AND EXISTS \(/g)).toHaveLength(2);
    expect(branch).not.toMatch(/\bOR EXISTS\b/);
    // The finished tournament branch is the one every CLASS 5 source shares: untouched.
    expect(patch).not.toMatch(/t\.status IN/);
    expect(constant('c_text_new')).toContain('is held by a live engine lease');
    // The classes earlier changes added are checked in the body before it is installed.
    expect(patch).toMatch(/patch lost an earlier class/);
    expect(sql).toMatch(
      /REVOKE ALL ON FUNCTION public\.fn_resolve_settled_financial_alerts\(boolean,\s*integer\)\s+FROM PUBLIC,\s*anon,\s*authenticated/
    );
    expect(constant('c_note_new')).toContain(MARKER);
  });

  it('proves each case on the installed CLASS 5 statements before COMMIT, never a whole pass, and unwinds', () => {
    const probe = sql.slice(
      sql.indexOf('-- @probe-exempt: public.fn_resolve_settled_financial_alerts'),
      sql.indexOf('DO $post$')
    );
    expect(probe.length).toBeGreaterThan(1000);
    // A whole resolver pass reads the entire alert ledger: the install never runs one.
    expect(sql).not.toMatch(/public\.fn_resolve_settled_financial_alerts\(\s*(true|false)/);
    // The statements are read back from the installed body, not retyped here.
    expect(probe).toContain(
      "v_def text := pg_get_functiondef('public.fn_resolve_settled_financial_alerts(boolean,integer)'::regprocedure);"
    );
    expect(probe).toContain("v_from := strpos(v_class, 'UPDATE public.financial_alerts a');");
    expect(probe).toContain("replace(v_update, 'a.id = ANY(v_ops_ids)', 'a.id = ANY($1)')");
    expect(probe).toContain('EXECUTE v_preview INTO v_previewed USING v_all;');
    expect(probe).toContain('EXECUTE v_update INTO v_closed USING v_all;');
    expect(probe).toMatch(/the CLASS 5 preview selected % of the probe alerts, expected %/);
    expect(probe).toMatch(/the CLASS 5 UPDATE closed % of the probe alerts, expected %/);
    expect(probe).toMatch(/an orphan claim alert for a completed tournament stayed open/);
    expect(probe).toMatch(/an orphan claim alert for a tournament that recovered stayed open/);
    expect(probe).toMatch(/an orphan claim alert closed on a lease alone, with no hand since/);
    expect(probe).toMatch(/an orphan claim alert closed on hands alone, with no live lease/);
    expect(probe).toMatch(/an orphan claim alert for an unknown tournament was closed/);
    expect(probe).toMatch(/RAISE EXCEPTION 'probe-unwind';/);
    expect(probe).toMatch(/IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;/);
    // Fixture rows are selected, never written as literal ids.
    expect(probe).not.toMatch(/'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'/);
    // The probe never touches a lease, a tournament or a hand.
    expect(probe).not.toMatch(
      /(INSERT INTO|UPDATE|DELETE FROM)\s+public\.(engine_tournament_leases|tournaments|tables|hand_atomic_commits)\b/
    );
  });

  it('is never dropped by a later full redefinition of the resolver', () => {
    for (const [name, text] of later) {
      if (/CREATE OR REPLACE FUNCTION public\.fn_resolve_settled_financial_alerts\(/.test(text)) {
        expect(
          text,
          `${name} redefines the alert resolver without the orphan claim rule`
        ).toContain(MARKER);
        expect(
          text.split(`'${SOURCE}'`).length - 1,
          `${name} redefines the alert resolver and the orphan claim source is not in both CLASS 5 predicates`
        ).toBeGreaterThanOrEqual(4);
      }
    }
  });
});
