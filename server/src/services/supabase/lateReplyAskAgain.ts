/**
 * A LATE REPLY IS ASKED FOR AGAIN (2026-12-25).
 *
 * The engine gives every database request one 15 second deadline. When the
 * gateway between the engine and PostgREST loses one reply, the caller used to
 * learn nothing until that deadline, so one lost reply held a whole table for
 * up to 15 seconds while the database sat idle.
 *
 * Production, December 24 and 25 2026 (Supabase edge log against the archived
 * engine log and hand_atomic_commits):
 *
 *   Nightly 35K, table d3155771, 11:36:55 PM CST. PostgREST answered the
 *   post-commit call in 13 ms and the envelope committed 0.17 s after the
 *   hand. The gateway delivered the reply 9.3 s later. The table waited 7.8 s.
 *
 *   Sunrise Bounty, table fe966415, 8:34:21 AM CST. No answer to the
 *   post-commit call within 15 s. The projection drain applied the envelope
 *   3.4 s after the hand; the table still waited 10.9 s for its own request.
 *
 *   Satellite f275d165, 11:36:52 PM CST. One GET of the elimination sweep
 *   never reached the edge log. The sweep that lifts the qualifier boundary
 *   stood behind it for 15 s with the event's tables parked; then table
 *   7f90507b's roster GET, answered in 12 ms, was delivered 10.8 s late.
 *
 * The median request in those same seconds still took about 90 ms, so a second
 * copy of the request is usually answered at once. That is what this does: a
 * request that is safe to send twice, on a path a table waits on, is sent
 * again when its reply is late, and the first good answer is used.
 *
 * WHAT IS SAFE TO SEND TWICE. Every GET and HEAD, and the RPCs named below,
 * each read on production before it was named. A write that is not in the list
 * is never repeated here: its caller owns the unknown outcome, as before.
 *
 * WHAT DOES NOT CHANGE. The deadline, the caller's abort and the bulkhead
 * permit (the copy travels under the permit the request already holds). The
 * original's own answer is final whatever its status; a copy's answer counts
 * only when it is a success, so a copy can never turn a request that worked
 * into a refusal.
 */

/** When a copy is sent, measured from the original. Both land inside the 3.35 s a folded hand is owed. */
export const LATE_REPLY_ASK_AGAIN_AT_MS: readonly number[] = [1_000, 2_500];

/**
 * Copies in flight at once across the process. Lost replies are a handful of
 * requests; when the database itself is slow every request is late, and more
 * copies than this would only add to its load.
 */
export const LATE_REPLY_MAX_COPIES_IN_FLIGHT = 8;

/**
 * Doors a table always waits on, whatever scope sent the request.
 *
 * The post-commit pair apply the immutable envelope of one committed hand
 * under its row lock and receipt. A repeat answers already_completed, and the
 * F06 'accepted' finish answers the same receipt again. The settlement loop
 * already repeats the call whenever it fails.
 *
 * The operator floor is one SELECT, read before every hand. It was missing
 * here until December 26: on December 25 at 9:49:57 PM CST a gateway stall
 * held table 1e15eefa 18 s on this read. Its caller's own second ask
 * (readOperatorFloor) is sent only while the rest still has time left.
 */
const DOORS_A_TABLE_ALWAYS_WAITS_ON: ReadonlySet<string> = new Set([
  'fn_ca_hand_post_commit_with_f06_receipt',
  'fn_ca_process_hand_post_commit_obligations',
  'fn_ca_operator_floor_state',
]);

export const ASK_AGAIN_SAFE_RPCS: ReadonlySet<string> = new Set([
  ...DOORS_A_TABLE_ALWAYS_WAITS_ON,
  // Answers whether a satellite's field has reached its tickets; it settles
  // nothing. While its answer is missing every table of the event is parked.
  'fn_get_satellite_qualifier_state',
  // Pure reads of the elimination and balance sweep.
  'fn_ca_tournament_rebuy_window',
  'fn_ca_read_tournament_balancer_board',
  // Pure reads of the cash hand boundary.
  'fn_cash_seat_moves_pending',
  'fn_nit_status',
]);

const RPC_PATH = /^\/rest\/v1\/rpc\/([A-Za-z0-9_]+)$/;

function pathOf(input: unknown): string | null {
  try {
    if (typeof input === 'string') return new URL(input).pathname;
    if (input instanceof URL) return input.pathname;
  } catch {
    /* not an absolute URL: not ours to repeat */
  }
  // A Request object owns a one-shot body stream; supabase-js never sends one.
  return null;
}

/**
 * May this request be sent twice? `tableIsWaiting` is true when it runs under
 * an event's authority or a cash table's critical scope. Some doors are
 * always waited on by the table that sent them.
 */
export function mayAskAgain(
  input: unknown,
  method: string | undefined,
  tableIsWaiting: boolean
): boolean {
  const path = pathOf(input);
  if (path === null || !path.startsWith('/rest/v1/')) return false;
  const rpc = RPC_PATH.exec(path)?.[1];
  if (rpc !== undefined)
    return (
      DOORS_A_TABLE_ALWAYS_WAITS_ON.has(rpc) || (tableIsWaiting && ASK_AGAIN_SAFE_RPCS.has(rpc))
    );
  const verb = (method ?? 'GET').toUpperCase();
  return tableIsWaiting && (verb === 'GET' || verb === 'HEAD');
}

export const LATE_REPLY_OUTCOMES = ['asked', 'copy_won', 'capped'] as const;
export type LateReplyOutcome = (typeof LATE_REPLY_OUTCOMES)[number];
const totals = new Map<LateReplyOutcome, number>(LATE_REPLY_OUTCOMES.map((o) => [o, 0] as const));
const count = (outcome: LateReplyOutcome): void => {
  totals.set(outcome, (totals.get(outcome) ?? 0) + 1);
};
let copiesInFlight = 0;

export function lateReplyTotals(): Record<LateReplyOutcome, number> & { inFlight: number } {
  return {
    asked: totals.get('asked') ?? 0,
    copy_won: totals.get('copy_won') ?? 0,
    capped: totals.get('capped') ?? 0,
    inFlight: copiesInFlight,
  };
}

/** Tests only: a fresh process has no history. */
export function resetLateReplyTotalsForTests(): void {
  for (const o of LATE_REPLY_OUTCOMES) totals.set(o, 0);
}

/** Prometheus exposition lines (every series present, even at zero). */
export function lateReplyPrometheusLines(): string[] {
  return [
    '# HELP poker_db_late_reply_total Database requests a table waits on whose reply was late (label: outcome). asked = a copy was sent; copy_won = the copy answered first; capped = no copy was sent because too many were in flight',
    '# TYPE poker_db_late_reply_total counter',
    ...LATE_REPLY_OUTCOMES.map(
      (o) => `poker_db_late_reply_total{outcome="${o}"} ${totals.get(o) ?? 0}`
    ),
  ];
}

export interface AnsweredRequest {
  response: Response;
  /** How long the request that answered took, not how long the caller waited. */
  elapsedMs: number;
}

/**
 * Send the request; while its reply is late, send a copy. Resolves with the
 * original's answer whatever it is, or with the first copy that succeeds.
 * Rejects only when nothing is left that could answer. Every request still
 * open when this settles is aborted and stops counting as in flight.
 */
export function askAgainWhenTheReplyIsLate(
  send: (signal: AbortSignal) => Promise<Response>,
  parent: AbortSignal
): Promise<AnsweredRequest> {
  return new Promise<AnsweredRequest>((resolve, reject) => {
    const open = new Map<AbortController, () => void>();
    const timers = new Set<ReturnType<typeof setTimeout>>();
    let settled = false;
    let originalError: unknown;

    const settle = (finish: () => void): void => {
      if (settled) return;
      settled = true;
      for (const timer of timers) clearTimeout(timer);
      parent.removeEventListener('abort', onParentAbort);
      finish();
      for (const [controller, close] of [...open]) {
        close();
        controller.abort(new Error('answered_by_another_copy'));
      }
    };
    const onParentAbort = (): void => settle(() => reject(parent.reason));

    const launch = (isCopy: boolean): void => {
      const controller = new AbortController();
      const startedAt = performance.now();
      if (isCopy) copiesInFlight++;
      const close = (): void => {
        if (open.delete(controller) && isCopy) copiesInFlight--;
      };
      open.set(controller, close);
      let sent: Promise<Response>;
      try {
        sent = send(AbortSignal.any([parent, controller.signal]));
      } catch (error) {
        sent = Promise.reject(error);
      }
      sent.then(
        (response) => {
          close();
          if (isCopy && response.status >= 400) {
            // Only the original may refuse. If it already failed, that failure
            // is what the caller hears.
            if (open.size === 0) settle(() => reject(originalError));
            return;
          }
          settle(() => {
            if (isCopy) count('copy_won');
            resolve({ response, elapsedMs: performance.now() - startedAt });
          });
        },
        (error: unknown) => {
          close();
          if (!isCopy) originalError = error;
          if (open.size === 0) settle(() => reject(originalError ?? error));
        }
      );
    };

    if (parent.aborted) {
      settle(() => reject(parent.reason));
      return;
    }
    parent.addEventListener('abort', onParentAbort, { once: true });
    launch(false);
    for (const at of LATE_REPLY_ASK_AGAIN_AT_MS) {
      const timer = setTimeout(() => {
        timers.delete(timer);
        if (settled) return;
        if (copiesInFlight >= LATE_REPLY_MAX_COPIES_IN_FLIGHT) {
          count('capped');
          return;
        }
        count('asked');
        launch(true);
      }, at);
      timers.add(timer);
    }
  });
}
