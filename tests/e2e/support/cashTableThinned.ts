export const TOO_FEW_SEATED = 'Mobile proof requires actual occupied seats';

/**
 * Players leave cash tables. On 2026-12-24 (run 51658645798) a table had two
 * players when it was chosen and one when it was measured, and the run went red.
 *
 * True only when the layout proof failed on that count alone AND the engine says
 * fewer than two are seated. A page showing one player while the engine seats
 * two or more is a defect in the page, and stays red.
 */
export function cashTableThinned(error: unknown, engineSeated: number | undefined): boolean {
  return (
    error instanceof Error && error.message.includes(TOO_FEW_SEATED) && (engineSeated ?? 0) < 2
  );
}
