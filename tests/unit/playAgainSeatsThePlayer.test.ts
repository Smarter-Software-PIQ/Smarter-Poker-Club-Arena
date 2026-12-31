/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  ROUND 12 — PLAY AGAIN IS A SEAT, NOT A LIST (2026-08-29)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * The ranking card's Play Again used to navigate to the tournaments list.
 * The supply audit proved the recycler keeps an open game at EVERY seat-first
 * stake x variant (48/48 combinations covered in production), so the honest
 * best answer is a seat: TournamentRankingHost now finds the open sibling -
 * same club, same buy-in, same game type, same seat-first class, the scoping
 * rule PR #1702 made law - resolves its live table through the same
 * occupancy election the engine uses, and lands the player on the felt.
 * Every miss falls back to the old list navigation.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sliceBlockAfter, sliceEnclosingBlock } from '../helpers/sourceWindow';

const root = join(__dirname, '..', '..');
const HOST = readFileSync(
  join(root, 'src', 'components', 'tournament', 'TournamentRankingHost.tsx'),
  'utf8'
);
const PAYLOAD = readFileSync(join(root, 'src', 'services', 'pendingSessionSummary.ts'), 'utf8');
const TABLE_PAGE = readFileSync(join(root, 'src', 'pages', 'TablePage.tsx'), 'utf8');
const RESULTS = readFileSync(
  join(root, 'src', 'pages', 'tournament', 'TournamentResultsPage.tsx'),
  'utf8'
);

describe('the payload carries the finished tournament id', () => {
  it('is declared on TournamentResult and published by the exit path', () => {
    expect(PAYLOAD).toContain('tournamentId?: string');
    expect(TABLE_PAGE).toContain('tournamentId: tid || undefined');
  });
});

describe('one finder answers every next-game question', () => {
  const lookup = sliceBlockAfter(HOST, 'const playAgain = useCallback');
  const DESTINATION = readFileSync(join(root, 'src', 'services', 'playAgain.ts'), 'utf8');

  it('the card holds no finder of its own', () => {
    // Two copies drifted: the card's matched fewer things than the invite's.
    expect(lookup).toContain('findPlayAgainDestination(tournamentId)');
    expect(lookup).not.toContain('supabase');
    expect(DESTINATION).toContain("from '../lib/nextOpenGame'");
    expect(DESTINATION).not.toContain('supabase');
  });

  it('resolves the live table through the occupancy election, never a raw newest-table guess', () => {
    expect(DESTINATION).toContain('resolveTournamentLiveTable');
  });

  it('a double tap cannot run two lookups, and a failure still leads somewhere', () => {
    expect(lookup).toContain('if (playAgainBusyRef.current) return');
    expect(lookup).toContain('play_again_lookup_failed');
    expect(lookup.match(/leaveFor\(openGames\)/g)).toHaveLength(2);
  });
});

describe('round 12: the mine filter is a join, not a client scan', () => {
  const loader = sliceEnclosingBlock(RESULTS, 'tournament:tournaments!', 0, 1);

  it('pushes the player filter into the query', () => {
    expect(loader).toContain(".from('tournament_players')");
    expect(loader).toContain('tournament:tournaments!tournament_players_tournament_id_fkey!inner(');
    expect(loader).toContain(".order('tournament(ended_at)', { ascending: false })");
    expect(loader).toContain(".order('tournament(id)', { ascending: false })");
    expect(loader).toContain(".eq('user_id', user.id)");
  });

  it('the paged fetch-every-entry scan is gone', () => {
    // Assert on the CODE, not the comment that records the removal
    // (handoff trap 6): the import and the call are what must be gone.
    expect(RESULTS).not.toContain("from '../../utils/fetchAllRows'");
    expect(RESULTS).not.toContain('fetchAllRows(');
  });
});
