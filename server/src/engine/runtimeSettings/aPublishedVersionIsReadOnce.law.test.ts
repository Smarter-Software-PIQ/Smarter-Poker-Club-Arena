/**
 * LAW: A PUBLISHED SETTINGS VERSION IS READ ONCE, NOT ONCE A DECISION (2027-01-01).
 *
 * Every Horse decision asked which of several hundred settings its hand changes and read all of them by name to
 * answer, half a percent of the engine's one thread at prime time. The answer belongs to the version, which is frozen.
 */
import { describe, expect, it } from 'vitest';
import { horseDecideOptsFromRuntimeSettings } from './apply.js';
import { COMPILED_RUNTIME_SETTINGS, type RuntimeSettingsSnapshot } from './snapshot.js';

const SETTING = 'horse.v67RiverRaiseShade';
function counted(values: Record<string, number>, frozen = true) {
  const reads = { count: 0 };
  const held = frozen ? Object.freeze({ ...values }) : { ...values };
  const snapshot = {
    version: 7,
    source: 'database',
    values: new Proxy(held, {
      get(target, key) {
        reads.count += 1;
        return Reflect.get(target, key);
      },
    }),
  } as unknown as RuntimeSettingsSnapshot;
  return { reads, held, snapshot: frozen ? Object.freeze(snapshot) : snapshot };
}

describe('the decision options of a published version', () => {
  it('are read once for every decision of that version', () => {
    const changed = { ...COMPILED_RUNTIME_SETTINGS.values, [SETTING]: 0.123 };
    const { reads, snapshot } = counted(changed);
    const first = horseDecideOptsFromRuntimeSettings(snapshot);
    expect(first).toEqual({ v67RiverRaiseShadeOverride: 0.123 });
    const once = reads.count;
    expect(once).toBeGreaterThan(100);
    for (let i = 0; i < 50; i++) expect(horseDecideOptsFromRuntimeSettings(snapshot)).toBe(first);
    expect(reads.count).toBe(once);
  });

  it('are remembered when there are none, as at the compiled defaults', () => {
    const { reads, snapshot } = counted({ ...COMPILED_RUNTIME_SETTINGS.values });
    expect(horseDecideOptsFromRuntimeSettings(snapshot)).toBeUndefined();
    const once = reads.count;
    expect(horseDecideOptsFromRuntimeSettings(snapshot)).toBeUndefined();
    expect(reads.count).toBe(once);
  });

  it('belong to their own version: the next one is read anew, and one that can still change always is', () => {
    const at = (value: number) =>
      counted({ ...COMPILED_RUNTIME_SETTINGS.values, [SETTING]: value }).snapshot;
    expect(horseDecideOptsFromRuntimeSettings(at(0.2))).toEqual({
      v67RiverRaiseShadeOverride: 0.2,
    });
    expect(horseDecideOptsFromRuntimeSettings(at(0.3))).toEqual({
      v67RiverRaiseShadeOverride: 0.3,
    });
    const { held, snapshot } = counted(
      { ...COMPILED_RUNTIME_SETTINGS.values, [SETTING]: 0.4 },
      false
    );
    expect(horseDecideOptsFromRuntimeSettings(snapshot)).toEqual({
      v67RiverRaiseShadeOverride: 0.4,
    });
    (held as Record<string, number>)[SETTING] = 0.5;
    expect(horseDecideOptsFromRuntimeSettings(snapshot)).toEqual({
      v67RiverRaiseShadeOverride: 0.5,
    });
  });
});
