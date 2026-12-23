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
 * A failed session read is unknown, never permission to restore an observer.
 * No registry writes here: the caller must reject stale account/read results first.
 */
export async function resolveLightningSeatRooms<T extends RecoverableSeatTable>(
  rows: readonly T[],
  readSession: (clusterId: string) => Promise<LightningMySession> = fetchMyLightningSession,
  keepAnchors: ReadonlySet<string> = new Set()
): Promise<{ rows: T[]; rooms: { poolSessionId: string; clusterId: string; meta: null }[] }> {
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
  let firstError: unknown = null;
  settled.forEach((outcome, idx) => {
    if (outcome.status === 'fulfilled') {
      sessions.set(outcome.value[0], outcome.value[1]);
    } else {
      failedClusters.add(clusters[idx]);
      if (firstError === null) firstError = outcome.reason;
    }
  });
  // Fail closed: if every queried cluster failed, propagate the error so callers
  // never restore an observer from an unknown ownership read. When other clusters
  // succeeded, drop only the failed cluster's anchor rows (never mount observers)
  // while recovering the healthy Lightning rooms.
  if (failedClusters.size > 0 && sessions.size === 0) {
    throw firstError;
  }
  const rooms: { poolSessionId: string; clusterId: string; meta: null }[] = [];
  const recoveredRows: T[] = [];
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
      continue;
    }
    recoveredRows.push(row);
  }
  return {
    rows: recoveredRows,
    rooms,
  };
}
