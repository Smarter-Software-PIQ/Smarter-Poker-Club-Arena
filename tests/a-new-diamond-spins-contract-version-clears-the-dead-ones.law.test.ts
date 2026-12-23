/**
 * LAW - a new Diamond Spins contract version cannot be added while a prior
 * version with no stored round and no caller still exists.
 *
 * Owner ruling, 2026-12-22: "clean up every single old dead version, that
 * should of been done after every update". By that date the wheel was on its
 * sixth contract, crash on its seventh and the choice games on their ninth,
 * and nobody had asked after any update which of the earlier ones could go.
 * The audit (docs/audits/2026-12-22-diamond-spins-dead-versions.md) found one
 * dead version, wheel contract 2, three months after it stopped being drawn.
 *
 * WHY A REGISTER. Whether a version is dead is two facts: nothing calls it,
 * and no stored round was sealed under it. A stored round is verified and
 * replayed under the version it was sealed with, so a version with rounds is
 * history, never dead. The first fact is in source and this law reads it. The
 * second is in production, so it is read by
 * scripts/ops/diamond-spins-version-evidence.sql and recorded in
 * scripts/ci/diamond-spins-version-register.json with the day it was read.
 *
 * WHAT FAILS HERE
 *  - a versioned function exists in the migrations and is not in the register:
 *    a new contract version was added without the review;
 *  - a game's highest version in the migrations is above reviewed_through, or
 *    the evidence was read before the newest version shipped;
 *  - a registered object is neither called nor backed by a stored round and is
 *    not dropped: it is dead, and the pull request that found it drops it;
 *  - a migration names a versioned object after the day the evidence was read:
 *    what a function calls can change in place (these bodies are patched with
 *    replace() from the live text, so no file holds them), and the only honest
 *    reading is production's;
 *  - the register names a caller that no migration ever wired to the object.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  REGISTER_PATH,
  ROOT,
  VERSIONED_NAME,
  deadObjects,
  functionSightings,
  namedTogether,
  names,
  newestNaming,
  register,
  standsInSource,
} from './helpers/diamondSpinsVersionRegister';

const REGISTER = register();
const objects = Object.entries(REGISTER.objects);
const review =
  'run scripts/ops/diamond-spins-version-evidence.sql read-only against production, ' +
  `then update ${REGISTER_PATH} and drop every prior object with no caller and no stored round ` +
  '(docs/audits/2026-12-22-diamond-spins-dead-versions.md shows the method)';

// The migration corpus is read once, outside any single assertion's time budget.
beforeAll(() => {
  functionSightings();
}, 180_000);

describe('every versioned Diamond Spins object has been reviewed', () => {
  it('registers every versioned function the migrations leave standing', () => {
    const standing = [...functionSightings().keys()].filter(
      (fn) => VERSIONED_NAME.test(fn) && standsInSource(fn)
    );
    expect(standing.length).toBeGreaterThan(30);
    const unregistered = standing.filter((fn) => !(fn in REGISTER.objects));
    expect(
      unregistered,
      `a new contract version was added without the dead-version review: ${review}`
    ).toEqual([]);
  });

  it('has reviewed each game through the highest version the migrations declare', () => {
    for (const [game, entry] of Object.entries(REGISTER.games)) {
      if (!entry.family) continue;
      const family = new RegExp(`^${entry.family}`);
      const versions = [...functionSightings().keys()]
        .filter((fn) => standsInSource(fn))
        .map((fn) => family.exec(fn)?.[1])
        .filter((v): v is string => v !== undefined)
        .map(Number);
      expect(
        versions.length,
        `${game}: no versioned function matched ${entry.family}`
      ).toBeGreaterThan(0);
      expect(
        Math.max(...versions),
        `${game} has a contract version above reviewed_through: ${review}`
      ).toBe(entry.reviewed_through);
    }
  });

  it('read production after the newest migration that names a versioned object', () => {
    expect(REGISTER.evidence_read_at).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const newest = newestNaming(Object.keys(REGISTER.objects));
    const shipped = `${newest.slice(0, 4)}-${newest.slice(4, 6)}-${newest.slice(6, 8)}`;
    expect(
      REGISTER.evidence_read_at >= shipped,
      `callers and stored rounds were read on ${REGISTER.evidence_read_at}, before ${newest} named a versioned Diamond Spins object: ${review}`
    ).toBe(true);
  });
});

describe('no dead version is left standing', () => {
  /** A caller and the bodies it was built from, nearest first. */
  const lineage = (caller: string): string[] => {
    const chain = [caller];
    while (typeof REGISTER.derived_from[chain[chain.length - 1]] === 'string' && chain.length < 10)
      chain.push(REGISTER.derived_from[chain[chain.length - 1]]);
    return chain;
  };
  const stored = (o: { game: string; version: string }) =>
    REGISTER.games[o.game]?.stored_versions[o.version] ?? 0;

  it('holds no object with no caller and no stored round unless it is dropped', () => {
    const dead = deadObjects(REGISTER);
    expect(
      dead,
      `dead versions: no caller and no stored round. Drop them in this pull request: ${review}`
    ).toEqual([]);
  });

  it('lets the next contract stand beside the current one until the current one is really dead', () => {
    const object = (version: string, called_by: string[]) => ({
      game: 'wheel' as const,
      version,
      status: 'live' as const,
      called_by,
      client: [],
    });
    const estate = (sixCallers: string[], sixRounds: number) => ({
      games: {
        ...REGISTER.games,
        wheel: { ...REGISTER.games.wheel, stored_versions: { '6': sixRounds } },
      },
      objects: {
        fn_wheel_v6_weights: object('6', sixCallers),
        fn_wheel_v7_weights: object('7', ['fn_wheel_spin_v7_core']),
      },
    });
    // Both live; then 6 uncalled but with stored rounds: both stand.
    expect(deadObjects(estate(['fn_wheel_spin_v6_core'], 929))).toEqual([]);
    expect(deadObjects(estate([], 929))).toEqual([]);
    // Uncalled and without a round: it must be dropped.
    expect(deadObjects(estate([], 0))).toEqual(['fn_wheel_v6_weights']);
  });

  it('calls an object live only when something calls it, and history only when rounds are stored', () => {
    for (const [fn, o] of objects) {
      if (o.status === 'live')
        expect(
          o.called_by.length + o.client.length,
          `${fn} is registered live with no caller`
        ).toBeGreaterThan(0);
      if (o.status === 'history')
        expect(
          stored(o),
          `${fn} is registered as history but version ${o.version} of ${o.game} holds no stored round`
        ).toBeGreaterThan(0);
    }
  });

  it('names only callers that a migration wired to the object, and client files that name it', () => {
    for (const [fn, o] of objects) {
      if (o.status === 'dropped') continue;
      for (const caller of o.called_by) {
        expect(
          standsInSource(caller),
          `${fn}: the register names caller ${caller}, which no migration leaves standing`
        ).toBe(true);
        expect(REGISTER.objects[caller]?.status, `${fn}: its caller ${caller} is dropped`).not.toBe(
          'dropped'
        );
      }
      // A body built from another with replace() inherits its calls, so no file
      // names that pair; at least one registered caller must be wired in source.
      if (o.called_by.length > 0)
        expect(
          o.called_by.some((caller) => lineage(caller).some((body) => namedTogether(fn, body))),
          `${fn}: no migration names it together with any registered caller (${o.called_by.join(', ')}); the register invents its callers`
        ).toBe(true);
      for (const path of o.client) {
        expect(existsSync(join(ROOT, path)), `${fn}: client file ${path} is gone`).toBe(true);
        expect(
          names(fn).test(readFileSync(join(ROOT, path), 'utf8')),
          `${fn}: ${path} no longer names it. If nothing else calls it and its version holds no stored round it is dead: ${review}`
        ).toBe(true);
      }
    }
  });

  it('keeps every object that is not dropped standing in the migrations', () => {
    for (const [fn, o] of objects) {
      if (o.status === 'dropped') continue;
      expect(
        standsInSource(fn),
        `${fn} is registered ${o.status} but a migration dropped it; a stored round may need it`
      ).toBe(true);
    }
  });
});
