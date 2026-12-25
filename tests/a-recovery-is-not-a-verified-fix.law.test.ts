/**
 * A RECOVERY IS NEVER A VERIFIED FIX.
 *
 * 2026-12-08 (owner delegated the ruling: "THIS IS YOUR CALL"): the proof
 * function answered verified=true, reviewed=true for three kinds of evidence
 * that only show the symptom cleared - Alertmanager's resolved twin, a local
 * runtime's next clean run, the engine crash alarm's resolved event - so the
 * digest filed 337 Alertmanager firings in 14 days under "fixed". A recovery
 * says the symptom stopped, not that the cause was fixed (CLAUDE.md 10.11).
 * 20261209054006 makes those three kinds answer `recovered` instead.
 *
 * These pins hold:
 *   - none of the three recovery shapes assigns kind, reference or verified;
 *   - each records the recovery time and a "cause not yet verified fixed" line;
 *   - the generic recovered block does not overwrite that evidence;
 *   - openclaw_recovery_twin (the recovery notice of an alert a PERSON marked
 *     verified_fixed) is not touched;
 *   - the install pins its pre and post images and proves itself live.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const FILE = join(ROOT, 'supabase/migrations/20261209054006_a_recovery_is_not_a_verified_fix.sql');
const sql = readFileSync(FILE, 'utf8');
const flat = (s: string) =>
  s
    .replace(/--[^\n]*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

function strings(tag: 'o' | 'n'): string[] {
  const block = sql.match(
    new RegExp(`c_${tag === 'o' ? 'old' : 'new'} := ARRAY\\[([\\s\\S]*?)\\];`)
  );
  if (!block) throw new Error(`no c_${tag} array`);
  return [...block[1].matchAll(new RegExp(`\\$${tag}\\$([\\s\\S]*?)\\$${tag}\\$`, 'g'))].map((m) =>
    flat(m[1])
  );
}

describe('a recovery is never a verified fix', () => {
  const olds = strings('o');
  const news = strings('n');

  it('replaces exactly the three recovery shapes and the recovered guard', () => {
    expect(olds).toHaveLength(7);
    expect(news).toHaveLength(7);
    for (const kind of [
      'alertmanager_resolved',
      'local_runtime_resolved',
      'engine_crash_alarm_resolved',
    ])
      expect(olds.some((o) => o.includes(`kind:='${kind}'`))).toBe(true);
  });

  it('no replacement assigns a fix kind, a reference or verified', () => {
    const joined = news.join(' ');
    expect(joined).not.toMatch(/\bkind\s*:=/);
    expect(joined).not.toMatch(/\breference\s*:=/);
    expect(joined).not.toMatch(/\bverified\s*:=/);
    expect(joined).not.toMatch(/\breviewed\s*:=/);
  });

  it('each recovery records its time and says the cause is not yet verified fixed', () => {
    const selects = news.filter((n) => n.startsWith('SELECT closed.id::text,'));
    expect(selects).toHaveLength(3);
    for (const s of selects) expect(s).toContain('INTO witness, v_recovered_at');
    const lines = news.filter((n) => n.startsWith('IF FOUND THEN v_recovery:='));
    expect(lines).toHaveLength(3);
    for (const l of lines) expect(l).toContain("cause not yet verified fixed'");
  });

  it('the generic recovered block cannot erase the recovery a source branch found', () => {
    expect(news[6]).toBe(
      "IF NOT verified AND NOT reviewed AND v_recovered_at IS NULL THEN IF original.status='resolved'"
    );
  });

  it('leaves the OpenClaw recovery twin of a person-verified fix alone', () => {
    expect(flat(sql)).not.toContain('openclaw_recovery_twin');
    expect(sql).toMatch(/fn_sp_original_alert_proof\(448530\)->>'kind' = 'openclaw_recovery_twin'/);
  });

  it('the install pins its pre and post images and proves itself live', () => {
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(sql).toContain("'eb7f9e9337fb207f3c615a9b14f69fc8'");
    expect(sql).toContain("'6edac103fee701360b3dd5041483dfa4'");
    expect(sql).toContain('RECOVERY_NOT_FIX_POSTIMAGE_MISMATCH');
    expect(sql).toMatch(/^-- @probe-for: public\.fn_sp_original_alert_proof$/m);
    expect(sql).toMatch(
      /^-- @live-proof: .*fn_sp_original_alert_proof\(455090\)->>'recovered'.*NOT COALESCE\(\(public\.fn_sp_original_alert_proof\(455090\)->>'verified'\)::boolean, true\)/m
    );
    expect(flat(sql)).not.toMatch(/\bUPDATE public\.operational_alert_events\b/i);
  });
});
