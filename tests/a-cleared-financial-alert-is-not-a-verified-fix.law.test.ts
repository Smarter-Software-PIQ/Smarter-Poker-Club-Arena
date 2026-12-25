/**
 * A CLEARED FINANCIAL ALERT IS NOT A VERIFIED FIX (2026-12-25).
 *
 * 20261209054006 stopped three recovery shapes from answering "verified". The
 * fourth, a resolved financial alert, was missed, so the owner's summary of
 * December 24 called 11 self-clearing hand-gap alerts "verified fixed".
 * The migration itself refuses any other starting body and checks the result.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = resolve(__dirname, '../supabase/migrations');
const NAME = '20261225162037_a_cleared_financial_alert_is_not_a_verified_fix.sql';
const sql = readFileSync(join(DIR, NAME), 'utf8');
const strings = (tag: 'o' | 'n') =>
  [...sql.matchAll(new RegExp(`\\$${tag}\\$([\\s\\S]*?)\\$${tag}\\$`, 'g'))].map((m) => m[1]!);

describe('a cleared financial alert is not a verified fix', () => {
  it('records a recovery and never a kind, a reference or a verdict', () => {
    const news = strings('n')
      .join('\n')
      .replace(/--[^\n]*/g, '');
    expect(news).toContain('INTO witness, v_recovered_at');
    expect(news).toContain("cause not yet verified fixed'");
    expect(news).not.toMatch(/\b(?:kind|reference|verified|reviewed)\s*:=/);
    expect(strings('o')).toHaveLength(2);
    expect(strings('n')).toHaveLength(2);
  });

  it('pins the body it replaces and the body it leaves', () => {
    expect(sql).toMatch(/@replaces-md5: public\.fn_sp_original_alert_proof\(bigint\)=[0-9a-f]{32}/);
    expect(sql).toContain('CLEARED_NOT_FIXED_PREIMAGE_DRIFT');
    expect(sql).toContain('CLEARED_NOT_FIXED_POSTIMAGE_MISMATCH');
    expect(sql).not.toMatch(/\b(?:UPDATE|INSERT INTO|DELETE FROM) public\./i);
  });

  it('no later migration lets a source clearing by itself set a verified kind', () => {
    const recovery = /kind:='(?:[a-z_]*_resolved|financial_alert|recovered|cleared)'/;
    const later = readdirSync(DIR).filter((f) => f.endsWith('.sql') && f > NAME);
    const bad = later.filter((f) => {
      const text = readFileSync(join(DIR, f), 'utf8');
      if (!text.includes('fn_sp_original_alert_proof')) return false;
      const added = text.replace(/\$o\$[\s\S]*?\$o\$/g, '').replace(/--[^\n]*/g, '');
      return recovery.test(added.replace(/strpos\([^\n]*/g, ''));
    });
    expect(bad).toEqual([]);
  });
});
