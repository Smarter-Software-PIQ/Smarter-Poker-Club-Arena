/**
 * POST /client-event — what the player's browser saw.
 *
 * Realtime programme Phase 2 (2026-09-05). The client reports its own
 * connection failures here: a socket closed, a watchdog teardown, an auth
 * refusal, the twenty-second auto-reload failsafe firing. Before this, all of
 * that lived and died inside the browser, which is why a 22-hour outage was
 * invisible to every dashboard the platform has.
 *
 * DESIGN RULES, all of them because this sits next to a live table:
 *
 *   - AUTHENTICATED, like every other player route. The user id comes from
 *     the verified token, never from the body: a client cannot report events
 *     "as" somebody else and cannot poison another player's reconnect count.
 *   - CHEAP AND SYNCHRONOUS. In-memory bookkeeping only, no database write
 *     and no await. A reconnect storm must not become a write storm on the
 *     one core the engine runs on.
 *   - 204, ALWAYS, for anything it accepts. The browser is told nothing it
 *     could act on, so a slow or failing telemetry path can never change what
 *     a player sees at the table.
 *   - UNAUTHENTICATED IS 401 AND NOTHING IS RECORDED, so this cannot be used
 *     as an anonymous write amplifier.
 */
import type { IncomingMessage, ServerResponse } from 'http';
import { authenticateRequest } from '../http/auth.js';
import {
  recordClientConnectionEvent,
  normalizeReason,
} from '../observability/ClientConnectionEvents.js';
import { rtaBehavioralMonitor } from '../security/realtimeIntegrityGuard.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ClientEventDeps {
  authenticate?: (req: IncomingMessage) => Promise<{ userId: string } | null>;
  record?: typeof recordClientConnectionEvent;
  recordFocusTelemetry?: typeof rtaBehavioralMonitor.recordFocusTelemetry;
  /**
   * Authoritative server-side lookup verifying `userId` currently holds a
   * non-Horse seat at `tableId`, returning the table's real `clubId` and
   * whether it is currently `userId`'s turn. Client-supplied `clubId` and
   * `duringTurn` are never trusted.
   */
  resolveTableContext?: (
    userId: string,
    tableId: string
  ) => { clubId: string | null; duringTurn: boolean } | null;
}

export async function handleClientEvent(
  req: IncomingMessage,
  res: ServerResponse,
  body: Record<string, unknown> | null,
  deps: ClientEventDeps = {}
): Promise<void> {
  const authenticate = deps.authenticate ?? authenticateRequest;
  const record = deps.record ?? recordClientConnectionEvent;

  const auth = await authenticate(req);
  if (!auth) {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: false, error: 'Authentication required' }));
    return;
  }

  const reason = body?.reason;
  record(auth.userId, normalizeReason(reason));

  // Non-blocking RTA focus-loss telemetry (flag-only; never blocks or bans).
  // Requires authoritative server-side confirmation that the caller is seated
  // at `tableId` so forged tableId/clubId payloads can never poison queues or
  // bypass per-user rate/cooldown limits.
  if (
    deps.resolveTableContext &&
    (reason === 'tab_blur_on_turn' ||
      reason === 'visibility_hidden_on_turn' ||
      reason === 'tab_blur' ||
      reason === 'visibility_hidden')
  ) {
    const rawTableId =
      typeof body?.tableId === 'string' && UUID_RE.test(body.tableId) ? body.tableId : null;
    if (rawTableId) {
      const seatCtx = deps.resolveTableContext(auth.userId, rawTableId);
      if (seatCtx) {
        const event =
          reason === 'visibility_hidden_on_turn' || reason === 'visibility_hidden'
            ? 'visibility_hidden'
            : 'blur';
        const recordFocus =
          deps.recordFocusTelemetry ??
          ((sample) => rtaBehavioralMonitor.recordFocusTelemetry(sample));
        try {
          recordFocus({
            userId: auth.userId,
            tableId: rawTableId,
            clubId: seatCtx.clubId,
            event,
            duringTurn: seatCtx.duringTurn,
          });
        } catch {
          /* telemetry is strictly non-blocking */
        }
      }
    }
  }

  // No body: there is nothing the client should do differently either way.
  res.writeHead(204);
  res.end();
}
