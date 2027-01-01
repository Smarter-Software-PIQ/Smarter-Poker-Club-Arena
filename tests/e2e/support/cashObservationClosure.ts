// The table in 52602867327 closed after hand 63774582. A quiet socket
// alone is never evidence that the club ended a game.
export async function confirmedCashClosure(
  error: unknown,
  last: { type: string; handNumber: number | null; at: number } | undefined,
  departures: number,
  read: () => Promise<{ status: string; current_players: number; updated_at: string } | null>
): Promise<boolean> {
  if (
    !(error instanceof Error) ||
    last?.type !== 'hand_complete' ||
    !last.handNumber ||
    departures < 1
  )
    return false;
  const silence =
    /^the connected table did not progress through a hand and automatically start the next: no live poker event for (\d+)ms after hand_complete for hand (\d+)$/.exec(
      error.message
    );
  if (!silence || Number(silence[2]) !== last.handNumber) return false;
  const row = await read().catch(() => null);
  if (row?.status !== 'closed' || row.current_players !== 0) return false;
  const elapsed = Date.parse(row.updated_at) - last.at;
  return elapsed >= 0 && elapsed <= Number(silence[1]);
}
