import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { horseCashStackCeilingBBFrom, horseDecideOptsFromRuntimeSettings } from './apply.js';
import {
  packRuntimeSettings,
  unpackRuntimeSettings,
  type PackedRuntimeSettings,
} from './packed.js';
import {
  COMPILED_RUNTIME_SETTINGS,
  parseRuntimeSettings,
  type RuntimeSettingsSnapshot,
} from './snapshot.js';

const published = (version: number): RuntimeSettingsSnapshot => {
  const parsed = parseRuntimeSettings({
    version,
    settings: { ...COMPILED_RUNTIME_SETTINGS.values },
  });
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.snapshot;
};
const wire = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

describe('the hand carries its settings packed', () => {
  it('gives back every setting exactly, frozen, through the wire', () => {
    const pinned = published(59);
    const back = unpackRuntimeSettings(
      wire(packRuntimeSettings(pinned))
    ) as RuntimeSettingsSnapshot;
    expect(back).toEqual(pinned);
    expect(Object.keys(back.values)).toEqual(Object.keys(pinned.values));
    expect(Object.isFrozen(back) && Object.isFrozen(back.values)).toBe(true);
    expect(horseDecideOptsFromRuntimeSettings(back)).toEqual(
      horseDecideOptsFromRuntimeSettings(pinned)
    );
  });

  it('is packed once per version, and stays small as options are added', () => {
    const pinned = published(60);
    const packed = packRuntimeSettings(pinned) as PackedRuntimeSettings;
    expect(packRuntimeSettings(pinned)).toBe(packed);
    expect(packRuntimeSettings(published(61))).not.toBe(packed);
    // 16.2 KB in full on 2026-12-23. No setting is named in the clear.
    expect(JSON.stringify(packed).length).toBeLessThan(JSON.stringify(pinned).length / 2);
    expect(packed).not.toHaveProperty('values');
  });

  it('still restores a hand retained in full by the release before it', () => {
    expect(unpackRuntimeSettings(wire(published(58)))).toEqual(published(58));
  });

  it('leaves the release before it on its compiled defaults, never on a crash', () => {
    const packed = wire(packRuntimeSettings(published(59))) as unknown as RuntimeSettingsSnapshot;
    expect(horseDecideOptsFromRuntimeSettings(packed)).toBeUndefined();
    expect(horseCashStackCeilingBBFrom(packed)).toBe(horseCashStackCeilingBBFrom(undefined));
  });

  it('refuses a packed text it cannot read, and packs nothing that can still change', () => {
    expect(() =>
      unpackRuntimeSettings({ version: 1, source: 'database', valuesPacked: 'bm90IGJyb3RsaQ==' })
    ).toThrow();
    const open = { version: 1, source: 'database', values: { a: 1 } };
    expect(packRuntimeSettings(open)).toEqual(open);
    expect(packRuntimeSettings(open)).not.toBe(open);
  });

  it('both ends of the retained hand use it', () => {
    const base = readFileSync(new URL('../ServerTableEngineBase.ts', import.meta.url), 'utf8');
    const dealing = readFileSync(
      new URL('../ServerTableEngineDealing.ts', import.meta.url),
      'utf8'
    );
    expect(base).toMatch(
      /k === 'currentHandRuntimeSettings'\s*\? packRuntimeSettings\(self\[k\]\)/
    );
    expect(dealing).toMatch(
      /key === 'currentHandRuntimeSettings'\s*\? unpackRuntimeSettings\(value\)/
    );
  });
});
