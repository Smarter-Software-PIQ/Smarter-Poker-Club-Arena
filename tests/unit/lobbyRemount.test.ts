/**
 * A LOBBY PAGE KEEPS ITS PLACE (2026-10-05)
 *
 * A lobby page that was landed on a list stays on its current page when it is
 * reopened, per the owner's October 30 instruction. Explicit list navigation
 * still remounts it.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { sliceBetween } from '../helpers/sourceWindow';

const MULTI = readFileSync(resolve(__dirname, '../../src/pages/MultiTablePage.tsx'), 'utf8');

describe('a landed lobby page stays open on a plain lobby request', () => {
  const reuse = sliceBetween(
    MULTI,
    "useMasterBusSubscription('OPEN_LOBBY_TAB', () => {",
    'if (prev.filter(isTableTab).length >= MAX_TABLES) {'
  );
  const open = sliceBetween(
    MULTI,
    'const openLobbyTabOn = useCallback(',
    'const consumeLobbyLanding = useCallback('
  );
  const consume = sliceBetween(
    MULTI,
    'const consumeLobbyLanding = useCallback(',
    'const handleAddTable = useCallback('
  );

  it('a landing marks the tab, and consuming the landing keeps the mark', () => {
    expect(open).toContain('lobbyLandedList: true');
    expect(consume).not.toContain('lobbyLandedList');
  });

  it('the reuse branch focuses the page without remounting or resetting it', () => {
    expect(reuse).toContain('setActiveIndex(existingLobby)');
    expect(reuse).not.toContain('setTables(');
    expect(reuse).not.toContain('++lobbyLandingNonceRef.current');
  });
});
