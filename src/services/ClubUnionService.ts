/**
 * WHERE A CLUB STANDS WITH A UNION, for its owner (2027-01-02).
 *
 * The union's own page sends everybody but its operators away, so the buttons it once had for
 * joining and leaving were on a page no club owner could open. The World Hub answers who may ask,
 * and the database decides whether the club can move and says what is left to do.
 */
import { unionApi } from './UnionApiService';

type Request = { status: string; at: string } | null;

export interface ClubUnionStanding {
  union: { id: string; name: string };
  inUnion: boolean;
  /** The newest of each, whatever its answer. */
  application: Request;
  leaveRequest: Request;
  reviewNote: string | null;
  /** Null for a club already in a union. */
  toDo: { ready: boolean; steps: string[]; rakeThisWeek: boolean } | null;
}

const row = (value: unknown, at: string): Request => {
  const r = value as Record<string, unknown> | null | undefined;
  return r && typeof r.status === 'string' ? { status: r.status, at: String(r[at] ?? '') } : null;
};

/** Null when there is nothing to offer: no union, or a World Hub that does not answer this yet. */
export async function readClubUnionStanding(clubId: string): Promise<ClubUnionStanding | null> {
  const answer: Record<string, unknown> = await unionApi.applicationStatus(undefined, clubId);
  const union = answer.union as { id?: unknown; name?: unknown } | null | undefined;
  if (!union || typeof union.id !== 'string' || typeof union.name !== 'string') return null;
  const inUnion = answer.inUnion === true;
  const toDo = answer.toDo as Record<string, unknown> | null | undefined;
  // A club outside a union whose check is missing is not a club with nothing to do.
  if (!inUnion && typeof toDo?.ready !== 'boolean') return null;
  const note = (answer.application as Record<string, unknown> | null)?.review_note;
  return {
    union: { id: union.id, name: union.name },
    inUnion,
    application: row(answer.application, 'applied_at'),
    leaveRequest: row(answer.leaveRequest, 'requested_at'),
    reviewNote: typeof note === 'string' && note.trim() ? note.trim() : null,
    toDo: inUnion
      ? null
      : {
          ready: toDo?.ready === true,
          steps: Array.isArray(toDo?.steps) ? (toDo.steps as unknown[]).map(String) : [],
          rakeThisWeek: toDo?.rakeThisWeek === true,
        },
  };
}
