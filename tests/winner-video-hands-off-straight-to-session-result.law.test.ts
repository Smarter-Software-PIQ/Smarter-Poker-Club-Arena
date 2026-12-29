/**
 * LAW (owner order December 28, 2026):
 * Once the Winners video starts (for both Sit & Go's and Spins), it must
 * NEVER take the player back to the table. As soon as the video ends playing
 * or is skipped/closed, the Session Result card is displayed immediately.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(__dirname, '..');
const read = (rel: string) => readFileSync(resolve(REPO_ROOT, rel), 'utf8');

describe('LAW: Winners video hands off straight to Session Result without returning to the table', () => {
  it('Cinema invokes onEnded as soon as the film reaches its final frame', () => {
    const cinema = read('src/components/motion/Cinema.tsx');
    // Even a load longer than the film must start the trophy at frame zero.
    const clock = cinema.indexOf("const playbackStart = kind === 'champion' ? performance.now()");
    expect(clock).toBeGreaterThan(cinema.indexOf('host.append(f.canvas)'));
    expect(cinema.slice(clock)).toContain('(performance.now() - playbackStart) / 1000');
    expect(cinema).toContain('onEnded?: () => void');
    expect(cinema).toContain('onEndedRef.current?.()');
  });

  it('TournamentWinnerOverlay passes onEnded and close to Cinema and invokes onDismiss immediately without fading back to the table', () => {
    const overlay = read('src/components/table/TournamentWinnerOverlay.tsx');
    expect(overlay).toContain('close={handleCinemaDismiss}');
    expect(overlay).toContain('onEnded={handleCinemaDismiss}');
    const start = overlay.indexOf('const handleCinemaDismiss = useCallback');
    const end = overlay.indexOf('}, [onDismiss]);', start);
    const body = overlay.slice(start, end);
    expect(body).toContain('onDismiss();');
    expect(body).not.toContain('setVisible(false)');
    expect(body).not.toContain('setTimeout');
  });

  it('TablePage flushes the pending Session Result exit immediately on winner dismiss without clearing the overlay first', () => {
    const tp = read('src/pages/TablePage.tsx');
    expect(tp).toContain('flushWinnerExitRef');
    const handlerStart = tp.indexOf('const handleDismissTournamentWinner = useCallback');
    const handlerEnd = tp.indexOf('const handleCloseHandHistory =', handlerStart);
    const handler = tp.slice(handlerStart, handlerEnd);
    expect(handler).toContain('const flush = flushWinnerExitRef.current;');
    expect(handler).toContain('flush();');
    expect(handler).toContain('return;');
  });

  it('TablePage latches the hero seat rotation anchor for tournaments so players never rotate when a Spin or Sit & Go ends', () => {
    const tp = read('src/pages/TablePage.tsx');
    expect(tp).toContain('latchedTournamentHeroSeatRef');
    expect(tp).toContain(
      'rotateSeatsForHero(baseSeatPositions, effectiveRotationHeroSeat, preferredVisualSlot)'
    );
  });
});
