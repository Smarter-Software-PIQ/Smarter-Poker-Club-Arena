import { isRetiredTournament } from '../../../lib/retiredTournamentVisibility';
import { isUUID } from '../../../utils/clubIdResolver';
import type { TournamentTabProps } from './types';

/** Only a recorded event id can be a route. A legacy target may contain a title. */
export function linkedTournament(row: TournamentTabProps['tournament'], satellite: boolean) {
  const id: unknown = satellite
    ? (row.satellite_target_id ?? row.satellite_target)
    : row.parent_tournament_id;
  return typeof id === 'string' &&
    isUUID(id) &&
    id.toLowerCase() !== row.id?.toLowerCase() &&
    !isRetiredTournament(id.toLowerCase())
    ? id
    : null;
}
