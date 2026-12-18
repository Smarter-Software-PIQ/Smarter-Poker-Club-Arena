import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isPending } from '../scripts/ci/window-queue-rehearsal.mjs';

/**
 * 2026-12-17, incident cef017f8. #13635 taught the applier, the queue check, the
 * installer plans, the window installer, the door checks and the live gate that a
 * schema_migrations row whose version is another committed file's is not this
 * file's install (scripts/ci/recorded-as-this-file.mjs). Three readers still
 * matched by name alone: the evening release plan, the queue rehearsal and (on
 * the writing side) the reserve script. Any script that reads the ledger by name
 * must ask the shared rule, so a new reader cannot reopen the gap.
 */
const ROOT = resolve(__dirname, '..');
const BY_NAME = /slice\(0,\s?55\)|left\(\$\d,\s?55\)|[^_]NAME_PREFIX\)/;
const SHARED = /recorded-as-this-file|window-migration-doors\.mjs|check-migrations-are-live\.mjs/;

describe('every ledger name reader uses the shared rule', () => {
  it('no script reads schema_migrations by name without recorded-as-this-file', () => {
    const offenders: string[] = [];
    for (const dir of ['scripts/ci', 'scripts/ops', '.github/workflows']) {
      for (const f of readdirSync(join(ROOT, dir))) {
        if (!/\.(mjs|yml|sh)$/.test(f) || /\.test\.mjs$/.test(f)) continue;
        if (f === 'recorded-as-this-file.mjs') continue;
        const text = readFileSync(join(ROOT, dir, f), 'utf8');
        if (!/schema_migrations|recordedNames/.test(text) || !BY_NAME.test(text)) continue;
        if (!SHARED.test(text)) offenders.push(`${dir}/${f}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('the release plan judges its queue with isHeld', () => {
    const plan = readFileSync(join(ROOT, 'scripts/ops/release-plan.mjs'), 'utf8');
    expect(plan).toMatch(/!isHeld\(d\.file, rows, committed\)/);
  });

  it('the rehearsal judges a name owned by another committed file as unrecorded', () => {
    const name = '20261217162721_horse_option_register_holdem_tournament_opener_facing_rerais.sql';
    const recordedNames = new Set(['horse_option_register_holdem_tournament_opener_facing_rerais']);
    const installed = new Set(['20261214041555']);
    const base = { recordedNames, now: Date.parse('2026-12-17T23:00:00Z') };
    // Without the ownership answer the name match hides it as history.
    expect(isPending(name, '20261217162721', installed, base)).toBe(false);
    // With it, the file is judged on its own evidence: recent, so pending.
    expect(
      isPending(name, '20261217162721', installed, { ...base, ownedElsewhere: () => true })
    ).toBe(true);
  });

  it('the reserve script refuses a taken name', () => {
    expect(readFileSync(join(ROOT, 'scripts/reserve-migration-version.sh'), 'utf8')).toMatch(
      /another migration already has this name/
    );
  });
});
