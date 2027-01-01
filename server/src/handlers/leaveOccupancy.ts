import type { IncomingMessage, ServerResponse } from 'http';
import { sendJSON } from '../http/respond.js';
import { authenticateRequest } from '../http/auth.js';
import { readBody } from '../http/body.js';
import { reportError } from '../services/errorReporter.js';
import {
  getSeatCashoutReceipt,
  requestLightningRoomDeparture,
  legacyLightningLeaveRequiresReload,
  requestSeatDeparture,
  tableBelongsToTournament,
} from '../services/supabase/seats.js';
import { evaluateCashSessions } from '../services/supabase/cashSessions.js';
import { handsLeftLabel, hitRunHandsRemaining } from '../engine/ChipContinuity.js';
import { tableHeldByRetainedHand } from '../engine/retainedHandHolds.js';
import { isMaintenanceFrozen } from '../maintenance/freezeState.js';

export interface LeaveOccupancyDeps {
  gameServer: {
    getTableEngine(tableId: string):
      | {
          adoptLightningBlindOff?(userId: string, occupancyId: string): void;
          leaveTable(
            userId: string,
            opts: { occupancyId: string; seatNumber: number; confirmHandCount?: boolean }
          ): Promise<{
            success: boolean;
            immediate: boolean;
            code?: string;
            tournament?: boolean;
            error?: string;
            stay_remaining_ms?: number;
            held?: boolean;
            blindOff?: boolean;
            hands_remaining?: number;
            needs_confirmation?: boolean;
          }>;
        }
      | null
      | undefined;
    /**
     * Lightning Phase 6 remediation: a pool_session_id (the player's Lightning
     * room) resolves to the anchor seat the chips sit in, so a leave from a
     * Lightning room is a leave from that seat, at that table's engine.
     */
    lightningAnchorFor?(
      roomId: string,
      userId: string
    ): Promise<{ anchorTableId: string; seatNumber: number; occupancyId: string } | null>;
  };
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Separate URL: an older engine must not silently ignore the occupancy contract. */
export async function handleLeaveOccupancy(
  req: IncomingMessage,
  res: ServerResponse,
  deps: LeaveOccupancyDeps,
  scopedLightning = false
): Promise<void> {
  try {
    const auth = await authenticateRequest(req);
    if (!auth) return sendJSON(res, 401, { success: false, error: 'Authentication required' });
    let body: unknown;
    try {
      body = JSON.parse(await readBody(req));
    } catch {
      return sendJSON(res, 400, { success: false, error: 'Invalid leave request' });
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return sendJSON(res, 400, { success: false, error: 'Invalid leave request' });
    }
    const requested = body as Record<string, unknown>;
    let { tableId, occupancyId, seatNumber } = requested;
    const poolSessionId = requested.poolSessionId;
    if (scopedLightning && (typeof poolSessionId !== 'string' || !UUID.test(poolSessionId)))
      return sendJSON(res, 400, { success: false, error: 'Original Lightning room required' });

    // A Lightning room is no table: the leave is the anchor seat's.
    if (
      !scopedLightning &&
      deps.gameServer.lightningAnchorFor &&
      typeof tableId === 'string' &&
      UUID.test(tableId) &&
      !deps.gameServer.getTableEngine(tableId)
    ) {
      const anchor = await deps.gameServer.lightningAnchorFor(tableId, auth.userId);
      if (anchor) {
        if (
          (occupancyId !== undefined && occupancyId !== anchor.occupancyId) ||
          (seatNumber !== undefined && seatNumber !== anchor.seatNumber)
        )
          return sendJSON(res, 409, {
            protocol: 'seat-occupancy-v1',
            success: false,
            immediate: false,
            code: 'STALE_OCCUPANCY',
            error: 'This Request Belongs To A Previous Seat.',
          });
        tableId = anchor.anchorTableId;
        occupancyId = anchor.occupancyId;
        seatNumber = anchor.seatNumber;
      }
    }
    if (
      typeof tableId !== 'string' ||
      !UUID.test(tableId) ||
      typeof occupancyId !== 'string' ||
      !UUID.test(occupancyId) ||
      typeof seatNumber !== 'number' ||
      !Number.isInteger(seatNumber) ||
      seatNumber < 0
    ) {
      return sendJSON(res, 400, { success: false, error: 'Original seat identity required' });
    }
    const envelope = {
      protocol: 'seat-occupancy-v1',
      occupancyId,
      seatNumber,
      ...(scopedLightning ? { poolSessionId } : {}),
    };
    const receiptForOriginal = () =>
      scopedLightning && typeof poolSessionId === 'string'
        ? getSeatCashoutReceipt(
            auth.userId,
            tableId as string,
            seatNumber as number,
            occupancyId as string,
            poolSessionId
          )
        : getSeatCashoutReceipt(
            auth.userId,
            tableId as string,
            seatNumber as number,
            occupancyId as string
          );
    const original = await receiptForOriginal();
    if (original)
      return sendJSON(res, 200, {
        ...envelope,
        success: true,
        immediate: true,
        cashout: original,
      });
    if (
      !scopedLightning &&
      requested.origin !== 'physical-table' &&
      (await legacyLightningLeaveRequiresReload(auth.userId, tableId, occupancyId))
    )
      return sendJSON(res, 409, {
        ...envelope,
        success: false,
        immediate: false,
        reloadRequired: true,
        code: 'STALE_OCCUPANCY',
        error: 'Refresh the table before leaving so your current Lightning room can be verified.',
      });
    const engine = deps.gameServer.getTableEngine(tableId);
    const stale = () =>
      sendJSON(res, 409, {
        ...envelope,
        success: false,
        immediate: false,
        code: 'STALE_OCCUPANCY',
        error: 'This Request Belongs To A Previous Seat.',
      });
    /** False when the exact stay is over; any other refusal throws. */
    const recordDeparture = async (): Promise<boolean> => {
      try {
        await requestSeatDeparture(
          auth.userId,
          tableId as string,
          seatNumber as number,
          occupancyId as string,
          'voluntary'
        );
        return true;
      } catch (error) {
        if (/CASHOUT_STALE_OCCUPANCY/.test(error instanceof Error ? error.message : ''))
          return false;
        throw error;
      }
    };
    /* A HELD TABLE STILL LETS ITS PLAYERS LEAVE (2026-12-25). While a refused
       hand holds a cash table there is no engine to run the leave, and this
       answered 503 for as long as the hold lasted. The request is recorded on
       the exact stay instead, as a mid-hand leave is: the seat is not dealt
       again, and the engine that takes the table over cashes it out. No chips
       move here, and neither the resume door nor the disposer reads anything
       this writes (they read the seat id, player, joined_at, left_at, stack).

       The hand count is asked first, as the table's own door asks it: a player
       who still owes hands confirms. Their leave is then recorded the same way;
       the cash-out door refuses it while hands are owed, and the engine that
       takes the table over blinds the seat off until they are played. */
    if (!engine && !scopedLightning && tableHeldByRetainedHand(tableId)) {
      const unconfirmed = () =>
        sendJSON(res, 503, {
          ...envelope,
          success: false,
          error: 'Could Not Confirm Your Leave Request. Please Try Again.',
        });
      if (isMaintenanceFrozen()) return unconfirmed();
      // No hand id: the database counts nothing for this, it only answers.
      const sessions = await evaluateCashSessions(tableId, [
        { user_id: auth.userId, active: false },
      ]);
      if (!sessions) return unconfirmed();
      // No row: this player holds no cash seat here, and the request below says so.
      const session = sessions.find((row) => row.user_id === auth.userId);
      const owed = session ? hitRunHandsRemaining(session, session.stack) : 0;
      if (owed > 0 && requested.confirmHandCount !== true)
        return sendJSON(res, 200, {
          ...envelope,
          success: false,
          immediate: false,
          code: 'LEAVE_LOCKED',
          needs_confirmation: true,
          hands_remaining: owed,
          error: handsLeftLabel(owed),
        });
      if (!(await recordDeparture())) return stale();
      return sendJSON(res, 200, {
        ...envelope,
        success: true,
        immediate: false,
        ...(owed > 0 ? { held: true, blindOff: true, hands_remaining: owed } : {}),
        cashout: null,
      });
    }
    /* A TOURNAMENT TABLE THAT HAS NOT STARTED STILL LETS ITS PLAYERS LEAVE
       (2026-12-31). QUICKSHOP POKER 2027 seated its field at 4:05 PM Chicago and
       could not finish launching until 6:34 PM. Its table had no engine all that
       time, and four leaves by two players were answered 503. Leaving a
       tournament never needed the engine: the seat stays, marked sitting out,
       which the database writes on the exact stay, and the engine that starts
       the event reads that seat. Nothing is paid and nobody is unregistered. */
    const unstartedTournamentTable =
      !!engine &&
      (engine as { engineLeaseScope?: unknown }).engineLeaseScope === 'tournament' &&
      (engine as { tableInfo?: unknown }).tableInfo === null;
    if (
      !scopedLightning &&
      !isMaintenanceFrozen() &&
      (unstartedTournamentTable || (!engine && (await tableBelongsToTournament(tableId))))
    ) {
      if (!(await recordDeparture())) return stale();
      return sendJSON(res, 200, {
        ...envelope,
        success: true,
        immediate: true,
        tournament: true,
        cashout: null,
      });
    }
    if (!engine || unstartedTournamentTable)
      return sendJSON(res, 503, {
        ...envelope,
        success: false,
        error: 'The Table Is Temporarily Unavailable. Please Try Again.',
      });
    // HIT AND RUN (owner 2026-11-06): the player saw "YOUR HAND COUNT IS NOT
    // COMPLETED" and chose to leave; their seat is blinded off for the rest.
    const confirmHandCount = requested.confirmHandCount === true;
    if (scopedLightning && typeof poolSessionId === 'string') {
      if (!engine.adoptLightningBlindOff)
        return sendJSON(res, 503, {
          ...envelope,
          success: false,
          error: 'Lightning leave is temporarily unavailable.',
        });
      const decision = await requestLightningRoomDeparture(
        poolSessionId,
        auth.userId,
        tableId,
        seatNumber,
        occupancyId,
        confirmHandCount
      );
      if (!decision.ok) {
        const needsConfirmation = decision.reason === 'LEAVE_LOCKED';
        return sendJSON(res, needsConfirmation ? 200 : 409, {
          ...envelope,
          success: false,
          immediate: false,
          code: decision.reason,
          needs_confirmation: needsConfirmation,
          hands_remaining: decision.hands_remaining,
          error: needsConfirmation
            ? 'Hands remain before leaving.'
            : 'Could not confirm this room and seat.',
        });
      }
      if (decision.blind_off) {
        engine.adoptLightningBlindOff(auth.userId, occupancyId);
        return sendJSON(res, 200, {
          ...envelope,
          success: true,
          immediate: false,
          held: true,
          blindOff: true,
          sittingOut: false,
          hands_remaining: decision.hands_remaining,
          cashout: null,
        });
      }
    }
    const result = await engine.leaveTable(auth.userId, {
      occupancyId,
      seatNumber,
      ...(confirmHandCount ? { confirmHandCount } : {}),
    });
    if (!result.success)
      return sendJSON(
        res,
        result.code === 'LEAVE_LOCKED' ? 200 : result.code === 'STALE_OCCUPANCY' ? 409 : 400,
        { ...result, ...envelope }
      );
    if (!result.immediate || result.tournament)
      return sendJSON(res, 200, {
        ...result,
        ...envelope,
        cashout: null,
      });
    const receipt = await receiptForOriginal();
    if (!receipt)
      return sendJSON(res, 503, {
        ...envelope,
        success: false,
        error: 'The Cashout Was Not Confirmed. Please Try Again.',
      });
    return sendJSON(res, 200, { ...envelope, success: true, immediate: true, cashout: receipt });
  } catch (error) {
    reportError(error, 'HTTP.leave_occupancy');
    return sendJSON(res, 503, {
      success: false,
      error: 'The Cashout Was Not Confirmed. Please Try Again.',
    });
  }
}
