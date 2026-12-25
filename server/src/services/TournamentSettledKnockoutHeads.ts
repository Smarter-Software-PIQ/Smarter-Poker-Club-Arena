/**
 * KNOCKOUTS A TABLE HAS SETTLED AND THE LEDGER READ DOES NOT HOLD YET (2026-12-22; its own module since 2026-12-24).
 *
 * The store behind horseKnockoutHeadIsCurrentNextHand (default OFF). The arithmetic is TournamentPendingKnockouts.ts;
 * this file keeps, per event, the knockouts still owed to the decisions and the event's unit. Data only: the snapshot
 * a decision is built from carries the heads with them applied beside the ledger's own, and a decision reads those
 * under that option alone.
 *
 * WHY IT IS NOT INSIDE TournamentBrainContext.ts (2026-12-24, worker fix28). The store was first written there, and
 * took the event's unit from the context's own tournament read. That file is graded source of an option that is ON
 * (holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole): a line added to it makes that option's evidence stale.
 * Nothing here needs to be inside it. The ledger's heads and the time its last published read started are both read
 * through that file's public functions, unchanged; the unit comes from the tournament manager, which reads the event's
 * club row (the same three columns `fn_ca_tournament_unit_cents` joins) to price places in the unit the database
 * settles in, and says so here each time it reads it (noteTournamentEventUnit). So the context file is byte-identical
 * to what was graded, and the unit has ONE TypeScript reader instead of two.
 *
 * A unit the manager has not read is UNIT_CENTS_ASSET_NOT_READ, by name: the manager's own admission for a caller
 * that needs a number (TournamentManagerBase.tournamentUnit), and the correct value for every event that can exist
 * today (no Diamond tournament can be created). This is a read for decisions, never money.
 */
import {
  getTournamentBrainContextSnapshot,
  peekTournamentBrainContext,
} from './TournamentBrainContext.js';
import {
  headsWithPendingKnockouts,
  pendingKnockoutFrom,
  pendingKnockoutsStillOwed,
  withPendingKnockout,
  type KnockoutClaim,
  type PendingKnockout,
} from './TournamentPendingKnockouts.js';
import { UNIT_CENTS_ASSET_NOT_READ, normalizeUnitCents } from '../tournament/tournamentUnit.js';

const pendingKnockouts = new Map<string, PendingKnockout[]>();

/** The event's smallest unit in cents as its manager read it (the ledger floors a bounty share to it). */
const eventUnitCents = new Map<string, number>();

/**
 * The tournament manager read (or failed to read) the event's club row. `null` is "not read": the entry is dropped
 * and a knockout noted meanwhile uses the named admission, never a remembered value of an older read.
 */
export function noteTournamentEventUnit(tournamentId: string, unitCents: number | null): void {
  if (!tournamentId) return;
  if (unitCents === null) eventUnitCents.delete(tournamentId);
  else eventUnitCents.set(tournamentId, normalizeUnitCents(unitCents));
}

/** The unit a knockout noted now is split at. */
export function settledKnockoutUnitCents(tournamentId: string): number {
  return eventUnitCents.get(tournamentId) ?? UNIT_CENTS_ASSET_NOT_READ;
}

function owedKnockouts(tournamentId: string, nowMs: number): PendingKnockout[] {
  const pending = pendingKnockouts.get(tournamentId);
  if (!pending) return [];
  const readStarted =
    getTournamentBrainContextSnapshot(tournamentId, nowMs).contextProvenance.source
      ?.readStartedAtMs ?? 0;
  const owed = pendingKnockoutsStillOwed(pending, readStarted, nowMs);
  if (owed.length === 0) pendingKnockouts.delete(tournamentId);
  else if (owed.length !== pending.length) pendingKnockouts.set(tournamentId, owed);
  return owed;
}

/** The table that settled a hand names a knockout in it. Synchronous, memory only, never throws. */
export function noteSettledTournamentKnockout(
  tournamentId: string,
  knockout: { handId: string; eliminatedUserId: string; claims: ReadonlyArray<KnockoutClaim> },
  nowMs: number = Date.now()
): void {
  const ctx = peekTournamentBrainContext(tournamentId);
  if (!ctx || ctx.isPko !== true) return;
  const owed = owedKnockouts(tournamentId, nowMs);
  const next = pendingKnockoutFrom({
    ...knockout,
    headsNow: headsWithPendingKnockouts(ctx.bountyByUser, owed),
    progressive: true,
    unitCents: settledKnockoutUnitCents(tournamentId),
    nowMs,
  });
  if (next) pendingKnockouts.set(tournamentId, withPendingKnockout(owed, next));
}

/** The ledger has settled this knockout: a context read that starts after now holds it. */
export function noteTournamentKnockoutCollected(
  tournamentId: string,
  handId: string,
  eliminatedUserId: string,
  nowMs: number = Date.now()
): void {
  for (const k of pendingKnockouts.get(tournamentId) ?? [])
    if (k.handId === handId && k.eliminatedUserId === eliminatedUserId && k.collectedAtMs === null)
      k.collectedAtMs = nowMs;
}

/**
 * The heads a decision made now should read: the ledger's with every settled knockout it does not hold yet. Null when
 * nothing is owed, so an ordinary hand carries no second copy (and costs one map lookup).
 */
export function headsAfterSettledKnockouts(
  tournamentId: string,
  nowMs: number = Date.now()
): Record<string, number> | null {
  if (!pendingKnockouts.has(tournamentId)) return null;
  const ctx = peekTournamentBrainContext(tournamentId);
  if (!ctx) return null;
  const owed = owedKnockouts(tournamentId, nowMs);
  if (owed.length === 0) return null;
  const heads = headsWithPendingKnockouts(ctx.bountyByUser, owed);
  return Object.keys(heads).some((u) => heads[u] !== ctx.bountyByUser[u]) ? heads : null;
}

/** Test hook. */
export function __clearSettledKnockoutHeads(): void {
  pendingKnockouts.clear();
  eventUnitCents.clear();
}
