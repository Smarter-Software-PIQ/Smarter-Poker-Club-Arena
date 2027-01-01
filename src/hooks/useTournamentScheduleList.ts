import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  tournamentScheduleService,
  type TournamentScheduleRow,
} from '../services/TournamentScheduleService';

/**
 * One read per requested owner/tab scope; unknown is never an empty success.
 * A union and a standalone club are the same kind of owner here.
 */
export function useTournamentScheduleList(
  ownerId: string | null | undefined,
  enabled: boolean,
  kind: 'union' | 'club' = 'union'
) {
  const scope = useMemo(() => ({ ownerId, enabled, kind }), [ownerId, enabled, kind]);
  const [result, setResult] = useState<{
    scope: typeof scope;
    rows: TournamentScheduleRow[];
    error: string | null;
  } | null>(null);

  useEffect(() => {
    if (!scope.enabled || !scope.ownerId) return;
    let live = true;
    const controller = new AbortController();
    const read =
      scope.kind === 'club'
        ? tournamentScheduleService.listForClub(scope.ownerId, controller.signal)
        : tournamentScheduleService.listForUnion(scope.ownerId, controller.signal);
    void read.then(
      (rows) => {
        if (live) setResult({ scope, rows, error: null });
      },
      () => {
        if (live) setResult({ scope, rows: [], error: 'Could Not Load Recurring Schedules.' });
      }
    );
    return () => {
      live = false;
      controller.abort();
    };
  }, [scope]);

  // A completed change belongs only to the owner whose row it changed.
  const updateRow = useCallback(
    (id: string, change: Partial<TournamentScheduleRow>) => {
      setResult((previous) =>
        previous?.scope === scope && !previous.error
          ? {
              ...previous,
              rows: previous.rows.map((row) => (row.id === id ? { ...row, ...change } : row)),
            }
          : previous
      );
    },
    [scope]
  );
  const current = scope.enabled && scope.ownerId && result?.scope === scope ? result : null;
  return {
    schedules: current?.rows ?? [],
    loading: Boolean(scope.enabled && scope.ownerId && !current),
    error: current?.error ?? null,
    updateRow,
  };
}
