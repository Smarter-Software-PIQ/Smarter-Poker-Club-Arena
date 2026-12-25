/**
 * MULTI-TABLE FOLLOW-UPS (2026-10-04)
 *
 * Defects found reviewing the day's tournament work on the tab strip, each
 * pinned here:
 *
 *   1. The lobby tab's landing list is ONE-SHOT. It used to stay stamped, so
 *      every later remount of the lobby in that tab was sent to tournaments.
 *   2. A second request for the same list lands again.
 *   3. A move is announced once per MOVE, not once per destination per mount.
 *   7. A move onto a table already open as a tab stamps that tab as moved.
 *   8. The seat-row move keeps the buy-in.
 *
 * 4, 5 and 6 were about the Quick Join sheet, removed on 2026-12-24.
 *
 * Source pins are bounded by structures (a declaration to the next one), never
 * by a character count.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { sliceBetween } from '../helpers/sourceWindow';
import { claimMoveAnnouncement } from '../../src/lib/moveAnnouncement';

const read = (p: string) => readFileSync(resolve(__dirname, '../..', p), 'utf8');
const MULTI = read('src/pages/MultiTablePage.tsx');
const HOME = read('src/pages/ClubHomePage.tsx');
// ─── 1 + 2: the landing list is one-shot, and every request lands ────────────

describe('A lobby list request lands on its list once per request', () => {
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

  it('every request stamps the list AND a fresh nonce, the same list included', () => {
    expect(open).toContain('lobbyLandingNonceRef.current += 1;');
    expect(open).toMatch(/lobbyGameType: list,\s*lobbyLandingNonce: nonce/);
    // The old guard made a repeat request for the same list a no-op.
    expect(open).not.toContain('t.lobbyGameType !== list');
    expect(open).toContain('cur.some(isLobbyTab)');
  });

  it('the page is keyed on the request, not on the list', () => {
    expect(MULTI).toContain('key={`${selectedClub}:${table.lobbyLandingNonce ?? 0}`}');
    expect(MULTI).not.toContain("${table.lobbyGameType ?? ''}");
    expect(MULTI).toContain('onInitialGameTypeConsumed={() => consumeLobbyLanding(table.id)}');
  });

  it('consuming clears the list and keeps the nonce, so nothing remounts', () => {
    expect(consume).toContain('{ ...t, lobbyGameType: undefined }');
    expect(consume).not.toContain('lobbyLandingNonce:');
    // An already-clear tab returns the same array: no render, no loop.
    expect(consume).toContain('t.id === tabId && t.lobbyGameType !== undefined');
  });

  it('neither moves the active tab', () => {
    for (const block of [open, consume]) expect(block).not.toContain('setActiveIndex');
  });

  it('the lobby page holds the landing for its own mount and reports it applied once', () => {
    expect(HOME).toContain(
      'const landingGameTypeRef = useRef<EmbeddedLobbyList | undefined>(initialGameType);'
    );
    const effect = sliceBetween(
      HOME,
      'if (viewPrefsOwner.current === resolvedClubId && !switchingAccounts) return;',
      'Record a preference and write it through in the same breath.'
    );
    expect(effect).toContain("const tab = landingGameTypeRef.current ?? p.tab ?? 'ALL';");
    const applied = effect.indexOf('if (!viewPrefsTouched.current) applyView(saved);');
    const reported = effect.indexOf('onInitialGameTypeConsumedRef.current?.()');
    expect(applied).toBeGreaterThan(0);
    expect(reported).toBeGreaterThan(applied);
    expect(effect).toContain('if (!landingReportedRef.current) {');
    // The cleared prop must not re-run this effect: that would cancel the
    // database's correction of the saved view for this visit.
    expect(effect).toContain('}, [resolvedClubId, currentUser?.id]);');
    // A club switch inside one mount drops the landing with the old club.
    expect(effect).toContain('if (switchingClubs) landingGameTypeRef.current = undefined;');
    // The wrapper hands the callback to the page content.
    expect(HOME.match(/onInitialGameTypeConsumed=\{onInitialGameTypeConsumed\}/g)).toHaveLength(1);
  });
});

// ─── 3: one announcement per move ────────────────────────────────────────────

describe('claimMoveAnnouncement', () => {
  it('A to B, back to A, then to B again is three announcements', () => {
    const said = new Set<string>();
    expect(claimMoveAnnouncement(said, 'A', 'B')).toBe(true);
    expect(claimMoveAnnouncement(said, 'B', 'A')).toBe(true);
    expect(claimMoveAnnouncement(said, 'A', 'B')).toBe(true);
    expect(claimMoveAnnouncement(said, 'B', 'A')).toBe(true);
  });

  it('one move heard on both transports is one announcement', () => {
    const said = new Set<string>();
    expect(claimMoveAnnouncement(said, 'A', 'B')).toBe(true);
    expect(claimMoveAnnouncement(said, 'A', 'B')).toBe(false);
    // ... and still one after the next move has been heard twice too.
    expect(claimMoveAnnouncement(said, 'B', 'C')).toBe(true);
    expect(claimMoveAnnouncement(said, 'B', 'C')).toBe(false);
  });

  it('two tabs moving at once do not silence or double each other', () => {
    const said = new Set<string>();
    expect(claimMoveAnnouncement(said, 'A', 'B')).toBe(true);
    expect(claimMoveAnnouncement(said, 'C', 'D')).toBe(true);
    expect(claimMoveAnnouncement(said, 'A', 'B')).toBe(false);
    expect(claimMoveAnnouncement(said, 'C', 'D')).toBe(false);
  });

  it('remembers only moves into tables the hero has not left', () => {
    const said = new Set<string>();
    for (const [from, to] of [
      ['A', 'B'],
      ['B', 'C'],
      ['C', 'A'],
      ['A', 'B'],
    ]) {
      claimMoveAnnouncement(said, from, to);
    }
    expect(Array.from(said)).toEqual(['A->B']);
  });

  it('both transports claim the move with its source, through the one announcer', () => {
    const announcer = sliceBetween(
      MULTI,
      'const announceTournamentMove = useCallback(',
      'const announceTournamentMoveRef = useRef'
    );
    expect(announcer).toContain(
      'if (!claimMoveAnnouncement(announcedMovesRef.current, fromId, destinationId)) return;'
    );
    expect(announcer).not.toContain('announcedMovesRef.current.has(destinationId)');
    // The seat-row path knows the tab it re-pointed ...
    expect(MULTI).toContain('announceTournamentMove(oldTab.id, newId, name);');
    // ... and the socket path knows the table that reported the move.
    expect(MULTI).toMatch(
      /announceTournamentMoveRef\.current\(\s*tableId,\s*updates\.movedToTableId\s*\)/
    );
  });
});

// ─── 7: a move onto an already-open tab ──────────────────────────────────────

describe('a tournament move onto a table already open as a tab', () => {
  const branch = sliceBetween(
    MULTI,
    'if (prev.some((t) => t.id === dest)) {',
    'const next = prev.slice();'
  );

  it('closes the old tab and stamps the open one as moved and seated', () => {
    // A cash must-move closes the old tab and says nothing more, as before.
    expect(branch).toContain(
      'if (!tabIsTournament(current)) return prev.filter((t) => t.id !== tableId);'
    );
    expect(branch).toMatch(/return prev\s*\.filter\(\(t\) => t\.id !== tableId\)\s*\.map\(/);
    expect(branch).toMatch(
      /t\.id === dest \? \{ \.\.\.t, arrivedByMoveAt: Date\.now\(\), seated: true \} : t/
    );
  });

  it('touches no active index', () => {
    expect(branch).not.toContain('setActiveIndex');
  });
});

// ─── 8: the buy-in survives the seat-row move ──

describe('the seat-row move', () => {
  it('the re-pointed tab carries the tournament buy-in', () => {
    const repoint = sliceBetween(
      MULTI,
      "event: 'INSERT',",
      'announceTournamentMove(oldTab.id, newId, name);'
    );
    const literal = repoint.slice(repoint.indexOf('t.id === oldTab.id'));
    expect(literal).toContain('arrivedByMoveAt: Date.now(),');
    expect(literal).toContain('tournamentBuyIn: t.tournamentBuyIn,');
  });
});
