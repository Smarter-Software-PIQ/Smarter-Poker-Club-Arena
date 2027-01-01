// enqueue_daily_mission_reset_notifications returns the entire batch count.
// Only the disposable player's receipt can prove delivery and replay for that player.
export async function proveMissionResetReplay<T extends { id: string }>(
  enqueue: () => Promise<number>,
  readPlayerCycle: () => Promise<T[]>,
  limit: number
): Promise<T> {
  async function deliver() {
    const total = await enqueue();
    if (!Number.isInteger(total) || total < 0 || total > limit) {
      throw new Error('Invalid Daily Missions reset batch count');
    }
    const rows = await readPlayerCycle();
    if (rows.length !== 1 || !rows[0]?.id) {
      throw new Error('Expected one Daily Missions reset receipt for the player and cycle');
    }
    return rows[0];
  }

  const first = await deliver();
  const replay = await deliver();
  if (replay.id !== first.id) throw new Error('Daily Missions replay replaced the receipt');
  return replay;
}
