/**
 * LAW: a certification club that returned its whole grant issued nothing, and
 * one that did not is counted in full.
 *
 * The rolling mint ceiling counted every test club's 100,000-chip grant and
 * never its return, so on 2026-12-17 the platform's own checks filled the
 * ceiling that protects players and locked out new clubs. The latest
 * definition of each reader is what production runs, so every migration that
 * redefines one whole body must carry the exclusion forward.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../supabase/migrations');
const VERSION = '20261218144605';
const files = readdirSync(DIR).filter((n) => /^\d{14}_.*\.sql$/.test(n));
const own = files.find((n) => n.startsWith(VERSION));
if (!own) throw new Error('the certification ceiling migration is missing');
const sql = readFileSync(resolve(DIR, own), 'utf8');

describe('both halves of the cycle are required, to the chip', () => {
  it('needs the registered 100,000 grant and posted burns that sum to it', () => {
    expect(sql).toMatch(/op_id = 'club-opening-grant:' \|\| p_club::text/);
    expect(sql).toMatch(/AND m\.amount = 100000\)/);
    for (const key of ['cert-retire:', 'cert-retire-bbj:', 'cert-retire-spin:'])
      expect(sql).toContain(`'${key}'`);
    expect(sql).toMatch(/l\.status = 'posted'\), 0\) = 100000;/);
  });

  it('is closed to every browser role', () => {
    expect(sql).toMatch(
      /REVOKE ALL ON FUNCTION smarter_private\.fn_ca_certification_grant_is_closed\(uuid\) FROM PUBLIC, anon, authenticated;/
    );
  });

  it('proves at install that an unreturned grant still counts', () => {
    expect(sql).toContain('a club that returned nothing is read as closed');
  });
});

describe('no later migration drops it', () => {
  const READERS: Array<[string, string]> = [
    ['fn_ca_mint_issued_24h', 'fn_ca_certification_grant_is_closed'],
    ['fn_ca_mint_velocity_watch', 'fn_ca_certification_grant_is_closed'],
    ['fn_sp_daily_metrics_compute', 'diamond_spin_days'],
  ];
  it.each(READERS)('%s keeps the exclusion in every later full definition', (fn, marker) => {
    const dropped = files
      .filter((n) => n.slice(0, 14) > VERSION)
      .filter((n) => {
        const text = readFileSync(resolve(DIR, n), 'utf8');
        return (
          new RegExp(`CREATE OR REPLACE FUNCTION (public\\.)?${fn}\\s*\\(`, 'i').test(text) &&
          !text.includes(marker)
        );
      });
    expect(dropped).toEqual([]);
  });
});
