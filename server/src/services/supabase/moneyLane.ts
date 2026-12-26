/**
 * MONEY HAS ITS OWN WAY IN (2026-12-26).
 *
 * Every hand save and purchase went through the gateway (PostgREST), which had
 * two costs:
 *
 *   - ONE WAY IN. When the gateway lost a reply, the copy sent for it
 *     (lateReplyAskAgain.ts) went through the same gateway.
 *   - A COLD START. The gateway closes connections that rest, and a new one
 *     has nothing planned. Seven one-row reads cost 16 ms and 4,697 pages on a
 *     fresh connection and 1.2 ms and 28 pages the second time (production,
 *     2026-12-26). A purchase runs hundreds of statements and comes along every
 *     ten seconds or so, so it nearly always paid that: a cash buy-in took
 *     965 ms on average and 89 ms at best.
 *
 * The same requests now go first over the engine's own database lane
 * (../lightningLaneSession.ts): six connections that stay open. The gateway is
 * the second way in. It is used when the lane is not ready or is full, when the
 * lane's outcome is unknown, and for every copy of a late request.
 *
 * WHY A SECOND SEND IS SAFE. Only requests that name their own receipt travel
 * here (HAND_SAVE_DOORS and KEYED_WRITE_DOORS): the database answers a repeat
 * from the receipt the first one wrote, so nothing is saved or charged twice.
 *
 * WHAT DOES NOT CHANGE. smarter_private.fn_engine_money_lane runs the same
 * request hook, as the same role, before it calls the same function. The answer
 * is handed back in the shape the gateway gives it, refusals included, so no
 * caller can tell which way a request went.
 *
 * This module holds no connection. client.ts asks it, and the lane registers
 * itself here, because the lane needs client.ts and would otherwise import it
 * in a circle.
 */

/** Each function's name on the lane, exactly as the database wrapper knows it. */
export const MONEY_LANE_OPERATIONS = {
  fn_ca_retain_hand_submission: 'retain_hand',
  fn_ca_commit_hand_submission: 'commit_hand',
  process_tournament_rebuy: 'tournament_purchase',
  fn_process_tournament_horse_addons_batch: 'horse_addons_batch',
  atomic_table_buyin: 'cash_buyin',
  fn_horse_fund_from_treasury: 'horse_cash_rebuy',
  fn_move_tournament_player: 'move_player',
  fn_move_tournament_players_batch: 'move_players_batch',
} as const;
export type MoneyLaneFunction = keyof typeof MONEY_LANE_OPERATIONS;

export function isMoneyLaneFunction(fn: string): fn is MoneyLaneFunction {
  return Object.prototype.hasOwnProperty.call(MONEY_LANE_OPERATIONS, fn);
}

/** What Postgres said when it refused, in the gateway's own field names. */
export interface MoneyLaneRefusal {
  code: string;
  message: string;
  details: string | null;
  hint: string | null;
}
export type MoneyLaneAnswer =
  /** Not a byte was sent. */
  | { sent: false }
  /** Sent, and nobody knows whether it was saved. */
  | { sent: true; known: false }
  | { sent: true; known: true; data: unknown; refusal: null }
  | { sent: true; known: true; data: null; refusal: MoneyLaneRefusal };

export type MoneyLane = (
  fn: MoneyLaneFunction,
  args: Record<string, unknown>
) => Promise<MoneyLaneAnswer>;

let lane: MoneyLane | null = null;
export function registerMoneyLane(next: MoneyLane | null): void {
  lane = next;
}

/**
 * The gateway's status for a database error code (PostgREST's documented
 * table). Callers and the bulkheads read the status, so it must match.
 */
export function gatewayStatusOf(code: string): number {
  const custom = /^PT(\d{3})$/.exec(code);
  if (custom) return Number(custom[1]);
  if (code === '42501') return 403;
  if (code === '23503' || code === '23505') return 409;
  if (code === '25006') return 405;
  if (code === '42883' || code === '42P01') return 404;
  if (code === '42P17') return 500;
  if (code === 'P0001') return 400;
  if (/^(08|53)/.test(code)) return 503;
  if (/^(0L|0P|28)/.test(code)) return 403;
  if (/^(09|25|2D|38|39|3B|40|54|55|57|58|F0|HV|P0|XX)/.test(code)) return 500;
  return 400;
}

const RPC_PATH = /\/rest\/v1\/rpc\/([A-Za-z0-9_]+)$/;

/** Is there a lane, and does it know this request? Without a lane the gateway is asked at once. */
export function moneyLaneTakes(input: unknown): boolean {
  return (
    lane !== null &&
    typeof input === 'string' &&
    isMoneyLaneFunction(RPC_PATH.exec(input)?.[1] ?? '')
  );
}

/**
 * Send this request over the lane. Resolves with the answer as the gateway
 * would have given it, or with null when the gateway must be asked: nothing
 * was sent, or it was sent and its outcome is unknown.
 */
export async function askTheMoneyLane(input: unknown, body: unknown): Promise<Response | null> {
  if (lane === null || typeof input !== 'string' || typeof body !== 'string') return null;
  const fn = RPC_PATH.exec(input)?.[1];
  if (fn === undefined || !isMoneyLaneFunction(fn)) return null;
  let args: Record<string, unknown>;
  try {
    args = JSON.parse(body) as Record<string, unknown>;
  } catch {
    return null;
  }
  const answer = await lane(fn, args);
  if (!answer.sent || !answer.known) return null;
  const headers = { 'content-type': 'application/json; charset=utf-8' };
  if (answer.refusal !== null) {
    return new Response(JSON.stringify(answer.refusal), {
      status: gatewayStatusOf(answer.refusal.code),
      headers,
    });
  }
  // A function that returns nothing answers 204 with no body.
  if (fn === 'atomic_table_buyin') return new Response(null, { status: 204 });
  return new Response(JSON.stringify(answer.data), { status: 200, headers });
}
