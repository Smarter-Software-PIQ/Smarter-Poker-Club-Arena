import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  EXPECTED,
  REDEFINITIONS,
  VERSION,
} from '../scripts/ci/await-certification-cleanup-safety.mjs';

/**
 * A MIGRATION THAT REDEFINES A GATE-PINNED FUNCTION UPDATES THE GATE IN THE
 * SAME PULL REQUEST (2026-12-17).
 *
 * scripts/ci/await-certification-cleanup-safety.mjs admits a production
 * verifier only when five certification cleanup functions match pinned md5s.
 * 20261217161515_hot_path_scans_fit_the_2xl_disk split one hand_history probe
 * in two of them (correctly, and with the same answers), the pins did not
 * move, and every Post-Deploy E2E run from about 16:38 UTC stopped at
 * "Cleanup function identity differs" with no client verdict at all.
 *
 * So the pins follow the migrations: any migration after the gate's own
 * (20261029193107) that redefines one of the guarded functions, by CREATE
 * FUNCTION or by patching pg_get_functiondef text, must be named in the gate's
 * REDEFINITIONS with the post-image md5 of every guarded function it changes.
 * docs/changelog/2026-12-17-the-cleanup-gate-follows-its-migrations.md.
 */

const ROOT = join(__dirname, '..');
const MIGRATIONS = join(ROOT, 'supabase', 'migrations');

const guarded = Object.keys(EXPECTED).map((signature) => ({
  signature,
  name: signature.replace(/^public\./, '').replace(/\(.*$/, ''),
}));

/** Which guarded signatures a migration file redefines. */
export function redefinedSignatures(sql: string): string[] {
  const code = sql.replace(/--[^\n]*/g, '');
  return guarded
    .filter(({ name }) => {
      const create = new RegExp(
        `CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+(?:"?public"?\\.)?"?${name}"?\\s*\\(`,
        'i'
      );
      const patch = new RegExp(`pg_get_functiondef\\s*\\(\\s*'public\\.${name}\\(`, 'i');
      return create.test(code) || (patch.test(code) && /\bEXECUTE\b/i.test(code));
    })
    .map(({ signature }) => signature);
}

describe('the certification cleanup gate follows its migrations', () => {
  it('detects both ways a migration redefines a guarded function', () => {
    expect(
      redefinedSignatures(
        'CREATE OR REPLACE FUNCTION public.fn_ca_prepare_unused_welcome_certification_board_games(p uuid)'
      )
    ).toEqual(['public.fn_ca_prepare_unused_welcome_certification_board_games(uuid)']);
    expect(
      redefinedSignatures(
        "src:=pg_get_functiondef('public.fn_guard_retired_club_mutation()'::regprocedure); EXECUTE src;"
      )
    ).toEqual(['public.fn_guard_retired_club_mutation()']);
    expect(
      redefinedSignatures('-- CREATE FUNCTION public.fn_guard_retired_club_mutation()')
    ).toEqual([]);
  });

  it('every later migration that redefines a guarded function is a gate step', () => {
    const steps = new Map(REDEFINITIONS.map((step) => [step.version, step]));
    const offenders: string[] = [];
    for (const file of readdirSync(MIGRATIONS)
      .filter((f) => f.endsWith('.sql'))
      .sort()) {
      const version = file.slice(0, 14);
      if (!/^\d{14}$/.test(version) || version <= VERSION) continue;
      const touched = redefinedSignatures(readFileSync(join(MIGRATIONS, file), 'utf8'));
      if (touched.length === 0) continue;
      const step = steps.get(version);
      if (!step || `${step.version}_${step.name}.sql` !== file) {
        offenders.push(`${file} redefines ${touched.join(', ')} with no REDEFINITIONS step`);
        continue;
      }
      for (const signature of touched)
        if (!(signature in step.definitions))
          offenders.push(`${file} redefines ${signature} but its step pins no post-image md5`);
    }
    expect(offenders).toEqual([]);
  });
});
