import {
  fetchMyLightningSession,
  hasLightningRoom,
  type LightningMySession,
} from './lightningSession';

export interface RecoverableSeatTable {
  id: string;
  cluster_id?: string | null;
  tournament_id?: string | null;
}

/** Resolve the durable admission to its private room before mounting any socket.
 * A failed session read is unknown, never permission to restore an observer:
 * that game's rows are left out and its cluster is named in `unreadClusters`,
 * so the caller restores every other seat now and asks about this one again.
 * `idOf` maps each kept seat's table to the tab that shows it.
 * No registry writes here: the caller must reject stale account/read results first.
 */
export async function resolveLightningSeatRooms<T extends RecoverableSeatTable>(
  rows: readonly T[],
  readSession: (clusterId: string) => Promise<LightningMySession> = fetchMyLightningSession,
  keepAnchors: ReadonlySet<string> = new Set()
): Promise<{
  rows: T[];
  rooms: { poolSessionId: string; clusterId: string; meta: null }[];
  idOf: Map<string, string>;
  unreadClusters: string[];
}> {
  const clusters = [
    ...new Set(
      rows
        .filter((r) => !keepAnchors.has(r.id) && !r.tournament_id && r.cluster_id)
        .map((r) => r.cluster_id!)
    ),
  ];
  const settled = await Promise.allSettled(
    clusters.map(async (id) => [id, await readSession(id)] as const)
  );
  const sessions = new Map<string, LightningMySession>();
  const failedClusters = new Set<string>();
  settled.forEach((outcome, idx) => {
    if (outcome.status === 'fulfilled') {
      sessions.set(outcome.value[0], outcome.value[1]);
    } else {
      failedClusters.add(clusters[idx]);
    }
  });
  const rooms: { poolSessionId: string; clusterId: string; meta: null }[] = [];
  const recoveredRows: T[] = [];
  const idOf = new Map<string, string>();
  for (const row of rows) {
    if (
      !keepAnchors.has(row.id) &&
      !row.tournament_id &&
      row.cluster_id &&
      failedClusters.has(row.cluster_id)
    ) {
      continue;
    }
    const session = row.cluster_id ? sessions.get(row.cluster_id) : null;
    if (
      !keepAnchors.has(row.id) &&
      !row.tournament_id &&
      session &&
      hasLightningRoom(session) &&
      session.anchorTableId === row.id &&
      session.poolSessionId &&
      row.cluster_id
    ) {
      rooms.push({ poolSessionId: session.poolSessionId, clusterId: row.cluster_id, meta: null });
      recoveredRows.push({ ...row, id: session.poolSessionId });
      idOf.set(row.id, session.poolSessionId);
      continue;
    }
    recoveredRows.push(row);
    idOf.set(row.id, row.id);
  }
  return {
    rows: recoveredRows,
    rooms,
    idOf,
    unreadClusters: [...failedClusters],
  };
}
