/**
 * LAW: A DATABASE DETECTOR THAT RAISES financial_alerts IS CLASSIFIED BY NAME,
 *      NEVER BY THE MONEY FALLBACK.
 *
 * A financial_alerts row reaches the Reliability Controller through the
 * financial-alerts and drift-incidents feeds, whose priority-400 fallback
 * rules file every unnamed detector as money_integrity (and the bare
 * 'financial-alerts' source falls to the priority-1000 'unclassified' rule
 * that no lane owns). The hand-gap detector was misfiled that way until
 * 20261212215714. On 2026-12-17 the new disk-wait detector (PR #13574,
 * source 'fn_ca_db_disk_wait_watch') would have been filed the same way:
 * read from production, reliability_classify('financial-alerts-updates',
 * 'fn_ca_db_disk_wait_watch', ...) = money_integrity, and the disk saturation
 * that ran from Dec 13 would again have reached the wrong lane or none.
 * 20261217193921 classifies it as database.
 *
 * Pinned: every detector in NON_MONEY_DETECTORS has a class rule, at a
 * priority ahead of the feed fallbacks (< 400), naming its own class, with
 * each underscore escaped (the rules match with ILIKE), and the latest
 * migration that touches its rule still names that class.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS = join(__dirname, '..', 'supabase', 'migrations');

const NON_MONEY_DETECTORS: Record<string, string> = {
  fn_ca_hand_gap_watch: 'table_liveness',
  fn_ca_db_disk_wait_watch: 'database',
};

const files = readdirSync(MIGRATIONS)
  .filter((f) => f.endsWith('.sql'))
  .sort();

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function escaped(name: string): string {
  return name.replace(/_/g, '\\_');
}

describe('a database detector raising financial_alerts is classified by name', () => {
  for (const [detector, klass] of Object.entries(NON_MONEY_DETECTORS)) {
    it(`${detector} is filed as ${klass}, ahead of the money fallback`, () => {
      const pattern = `'${escaped(detector)}'`;
      const touching = files.filter((f) => {
        const sql = readFileSync(join(MIGRATIONS, f), 'utf8');
        return sql.includes('smarter_private.reliability_alert_classes') && sql.includes(pattern);
      });
      expect(touching.length, `a migration classifies ${detector}`).toBeGreaterThan(0);
      const latest = readFileSync(join(MIGRATIONS, touching[touching.length - 1]), 'utf8');
      const insert = new RegExp(
        `SELECT\\s+(\\d+),\\s*'%',\\s*${escapeRe(pattern)},\\s*'%',(?:\\s*'%',)?\\s*'([a-z_]+)'`
      ).exec(latest);
      expect(insert, `${touching[touching.length - 1]} inserts the ${detector} rule`).not.toBeNull();
      expect(Number(insert![1])).toBeLessThan(400);
      expect(insert![2]).toBe(klass);
    });
  }

  it('the disk-wait rule proves itself on every feed, and keeps the money fallback for the rest', () => {
    const sql = readFileSync(
      join(MIGRATIONS, '20261217193921_the_disk_wait_alert_is_a_database_incident.sql'),
      'utf8'
    );
    for (const feed of [
      'financial-alerts',
      'financial-alerts-backfill',
      'financial-alerts-updates',
      'drift-incidents-backfill',
      'drift-incidents-updates',
    ]) {
      expect(sql).toContain(`'${feed}'`);
    }
    expect(sql).toMatch(/IS DISTINCT FROM 'database' THEN\s+RAISE EXCEPTION/);
    expect(sql).toMatch(/'fn_ca_ledger_replay'[\s\S]*IS DISTINCT FROM 'money_integrity'/);
    expect(sql).not.toMatch(/escalate_immediately\s*=\s*true/);
  });
});
