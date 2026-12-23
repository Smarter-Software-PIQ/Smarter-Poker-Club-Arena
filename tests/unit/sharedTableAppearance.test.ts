import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  flushObservedTableWrites,
  observedTable,
  rememberObservedTable,
  type SharedTableAppearance,
} from '../../src/lib/sharedTableAppearance';

const BASE_APPEARANCE: SharedTableAppearance = {
  skin: 'classic',
  background: 'dark',
  cardBack: 'navy',
  faceDeck: 'classic',
  showAvatars: true,
  fourColor: true,
  maxPlayers: 6,
};

describe('sharedTableAppearance off-frame persistence', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    flushObservedTableWrites();
    localStorage.clear();
  });

  afterEach(() => {
    flushObservedTableWrites();
    localStorage.clear();
    vi.useRealTimers();
  });

  it('serves immediate read-after-write without synchronous localStorage.setItem on the frame', () => {
    const setSpy = vi.spyOn(localStorage, 'setItem');

    rememberObservedTable('table-1', 'viewer-1', 42, BASE_APPEARANCE, [
      { id: 'viewer-1', avatar: '/avatars/free/shark.png' },
    ]);

    // Zero synchronous localStorage writes on the animation frame
    expect(setSpy).not.toHaveBeenCalled();

    // Immediate read sees the exact observation
    const immediate = observedTable('table-1', 'viewer-1', 42);
    expect(immediate?.appearance.skin).toBe('classic');
    expect(immediate?.seats).toHaveLength(1);

    // Coalesces a rapid second write (e.g. HAND_COMPLETE -> HAND_STARTED) into one write
    rememberObservedTable('table-1', 'viewer-1', 42, { ...BASE_APPEARANCE, skin: 'gold' }, [
      { id: 'viewer-1', avatar: '/avatars/free/shark.png' },
    ]);
    expect(setSpy).not.toHaveBeenCalled();

    // Flushing off-frame persists exactly once with the latest value
    vi.runAllTimers();
    expect(setSpy).toHaveBeenCalledTimes(1);

    const persisted = observedTable('table-1', 'viewer-1', 42);
    expect(persisted?.appearance.skin).toBe('gold');
    setSpy.mockRestore();
  });

  it('flushObservedTableWrites persists pending entries immediately', () => {
    const setSpy = vi.spyOn(localStorage, 'setItem');

    rememberObservedTable('table-2', 'viewer-2', 99, BASE_APPEARANCE, []);
    expect(setSpy).not.toHaveBeenCalled();

    flushObservedTableWrites();
    expect(setSpy).toHaveBeenCalledTimes(1);
    expect(observedTable('table-2', 'viewer-2', 99)?.appearance.maxPlayers).toBe(6);
    setSpy.mockRestore();
  });
});
