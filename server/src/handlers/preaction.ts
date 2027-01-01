/**
 * `POST /preaction` — Bible V8 §4.15: set or clear pre-action.
 *
 * Extracted Phase U3.3 (2026-04-23). Byte-identical.
 * Body: `{ tableId, action, maxCallAmount?, handId?, actionContext? }`.
 */

import type { IncomingMessage, ServerResponse } from 'http';
import { sendJSON } from '../http/respond.js';
import { authenticateRequest } from '../http/auth.js';
import { readBody } from '../http/body.js';
import { reportError } from '../services/errorReporter.js';

export interface PreactionDeps {
  gameServer: {
    getTableEngine(tableId: string):
      | {
          setPreAction(
            userId: string,
            action: string,
            maxCallAmount?: number,
            handId?: string,
            seenActionContext?: string
          ): { success: boolean; [k: string]: unknown };
          awaitActionPersistence?: () => Promise<void>;
        }
      | null
      | undefined;
  };
}

export async function handlePreaction(
  req: IncomingMessage,
  res: ServerResponse,
  deps: PreactionDeps
): Promise<void> {
  try {
    const auth = await authenticateRequest(req);
    if (!auth) {
      return sendJSON(res, 401, { success: false, error: 'Authentication required' });
    }

    const body = JSON.parse(await readBody(req));
    const { tableId, action, maxCallAmount, handId, actionContext } = body;
    const userId = auth.userId;

    if (!tableId || !action) {
      return sendJSON(res, 400, { success: false, error: 'Missing tableId or action' });
    }

    const engine = deps.gameServer.getTableEngine(tableId);
    if (!engine) {
      return sendJSON(res, 404, { success: false, error: 'Table engine not found' });
    }

    // `handId` comes only from a Lightning room, which arms for that hand alone.
    const result = engine.setPreAction(
      userId,
      action,
      maxCallAmount,
      typeof handId === 'string' ? handId : undefined,
      // The decision the browser showed. An arm on the player's own turn that
      // can put chips in acts only against that decision (PreActionOnOwnTurn).
      typeof actionContext === 'string' ? actionContext : undefined
    );
    if (!result.success) {
      return sendJSON(res, 400, result);
    }
    if ((result as { immediateActionExecuted?: boolean }).immediateActionExecuted) {
      try {
        await engine.awaitActionPersistence?.();
      } catch (persistErr) {
        reportError(persistErr, 'HTTP.preaction_persistence_failed', { tableId, userId });
        return sendJSON(res, 503, {
          success: false,
          code: 'ACTION_OUTCOME_PENDING',
          error: 'Action persistence is unconfirmed',
        });
      }
      const { immediateActionExecuted: _omit, ...publicResult } = result;
      return sendJSON(res, 200, publicResult);
    }
    return sendJSON(res, 200, result);
  } catch (err: unknown) {
    reportError(err, 'HTTP.preaction_error');
    return sendJSON(res, 500, { success: false, error: 'Invalid request body' });
  }
}
