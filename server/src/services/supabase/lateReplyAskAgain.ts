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
 * THE HAND SAVE (December 26). In the gateway stall of December 25, 9:49:50 PM
 * CST, 8 of the 20 late tournament hands waited on their own save, up to
 * 15.8 s. Its caller already sends the identical save again, but only after
 * the whole deadline. See HAND_SAVE_DOORS for why a copy is safe and how its
 * answer is judged.
 *
 * WHAT DOES NOT CHANGE. The deadline, the caller's abort and the bulkhead
 * permit (the copy travels under the permit the request already holds). The
 * original's own answer is final whatever its status; a copy's answer counts
 * only when it is a success, so a copy can never turn a request that worked
 * into a refusal. The hand save is stricter still (HAND_SAVE_DOORS).
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { eventLoopStallClock } from './eventLoopStall.js';

const tableLoop = new AsyncLocalStorage<true>();

/**
 * Run a table's own dealing loop. Everything it reads is a read its table
 * waits on, so no call site can be forgotten.
 *
 * A tournament table already says so through its event's authority. A cash
 * table never did: on December 25 at 9:49:50 PM CST one waited 17.0 s on
 * fn_nit_status and another 13.5 s on its hand number, and naming fn_nit_status
 * below did not help, because the name counts only where a table is waiting.
 */
export function runAsATablesOwnLoop<T>(work: () => Promise<T>): Promise<T> {
  return tableLoop.run(true, async () => await work());
}

export function isATablesOwnLoop(): boolean {
  return tableLoop.getStore() === true;
}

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

/**
 * The two doors that save a finished hand, each with the words that mean "saved".
 *
 * Both take one exclusive transaction lock on this table and hand number before
 * anything else (smarter_private.assert_retained_hand_submission), so two copies
 * run one after the other and the second is answered from the first one's
 * record: `replay: true`. Neither can save or pay a hand twice.
 *
 * These doors also refuse with HTTP 200 and `success: false`, and two copies
 * that cross may refuse each other (F06_HAND_DISPATCH_BUSY). A refusal from any
 * copy, the original included, therefore says nothing while another is open:
 * the caller treats some refusals as final and stops the table.
 */
export const HAND_SAVE_DOORS: ReadonlyMap<string, readonly string[]> = new Map([
  ['fn_ca_retain_hand_submission', ['retained']],
  ['fn_ca_commit_hand_submission', ['success', 'atomic_hand_commit']],
]);

/**
 * When a purchase is asked for again. A purchase waits its turn behind the
 * other purchases of its event (mean 0.9 s in a Free Buy), and a copy joins the
 * same line, so it is sent only when the reply is late even for a rush.
 */
export const PURCHASE_ASK_AGAIN_AT_MS: readonly number[] = [5_000, 9_000];

interface KeyedWriteDoor {
  /** The words in a 200 answer that mean "done". Empty: any success. */
  readonly says: readonly string[];
  /** The request names its own receipt, so the database answers a copy from it. */
  readonly named: (body: Record<string, unknown>) => boolean;
  readonly askAgainAtMs: readonly number[];
}
const isKey = (value: unknown): boolean => typeof value === 'string' && value.trim() !== '';

/**
 * Writes that name their own receipt (December 26): purchases and seat moves.
 *
 * Each door reads or claims the receipt of its key before it moves anything,
 * and writes that receipt in the same transaction as the money or the seat. A
 * copy that arrives while the first is running waits for it, then answers from
 * its receipt. So a purchase is charged once however many copies arrive, even
 * when a copy is still queued after the caller has its answer. Proved against
 * the production bodies in scripts/ci/test-a-late-purchase-is-charged-once.sh.
 *
 * A request without its key is never copied: nothing would stop a second
 * charge. `named` is that test, and every engine caller passes it.
 */
export const KEYED_WRITE_DOORS: ReadonlyMap<string, KeyedWriteDoor> = new Map([
  [
    // Rebuys and re-entries carry p_client_token; an add-on's receipt is its
    // event and player, because an entry takes one add-on.
    'process_tournament_rebuy',
    {
      says: ['success'],
      named: (b) => isKey(b.p_client_token) || b.p_rebuy_type === 'addon',
      askAgainAtMs: PURCHASE_ASK_AGAIN_AT_MS,
    },
  ],
  [
    'fn_process_tournament_horse_addons_batch',
    { says: ['ok'], named: () => true, askAgainAtMs: PURCHASE_ASK_AGAIN_AT_MS },
  ],
  [
    'atomic_table_buyin',
    {
      says: [],
      named: (b) => isKey(b.p_idempotency_key),
      askAgainAtMs: PURCHASE_ASK_AGAIN_AT_MS,
    },
  ],
  [
    'fn_horse_fund_from_treasury',
    { says: ['success'], named: (b) => isKey(b.p_op_id), askAgainAtMs: PURCHASE_ASK_AGAIN_AT_MS },
  ],
  // A seat move: its table is parked until the reply arrives.
  [
    'fn_move_tournament_player',
    { says: ['ok'], named: (b) => isKey(b.p_request_id), askAgainAtMs: LATE_REPLY_ASK_AGAIN_AT_MS },
  ],
  [
    'fn_move_tournament_players_batch',
    {
      says: ['ok'],
      named: (b) =>
        Array.isArray(b.p_moves) &&
        b.p_moves.length > 0 &&
        b.p_moves.every((m) => isKey((m as { request_id?: unknown } | null)?.request_id)),
      askAgainAtMs: LATE_REPLY_ASK_AGAIN_AT_MS,
    },
  ],
]);

const rpcOf = (input: unknown): string => RPC_PATH.exec(pathOf(input) ?? '')?.[1] ?? '';

/** The keyed door this request goes through, only when the request names its receipt. */
function keyedWrite(input: unknown, body: unknown): KeyedWriteDoor | undefined {
  const door = KEYED_WRITE_DOORS.get(rpcOf(input));
  if (door === undefined || typeof body !== 'string') return undefined;
  try {
    const parsed = JSON.parse(body) as Record<string, unknown> | null;
    return parsed && typeof parsed === 'object' && door.named(parsed) ? door : undefined;
  } catch {
    return undefined;
  }
}

/** When this request's copies are sent. */
export function askAgainAtMs(input: unknown, body: unknown): readonly number[] {
  return keyedWrite(input, body)?.askAgainAtMs ?? LATE_REPLY_ASK_AGAIN_AT_MS;
}

export type SavedAnswer = (response: Response) => Promise<boolean>;

/**
 * For a hand save, a purchase or a seat move, tells "saved" from every other
 * answer; undefined for any other request.
 */
export function savedAnswer(input: unknown, body?: unknown): SavedAnswer | undefined {
  const fields = HAND_SAVE_DOORS.get(rpcOf(input)) ?? keyedWrite(input, body)?.says;
  if (fields === undefined) return undefined;
  return async (response) => {
    if (!response.ok) return false;
    if (fields.length === 0) return true;
    try {
      const body = (await response.clone().json()) as Record<string, unknown> | null;
      return fields.every((field) => body?.[field] === true);
    } catch {
      return false;
    }
  };
}

export const ASK_AGAIN_SAFE_RPCS: ReadonlySet<string> = new Set([
  ...DOORS_A_TABLE_ALWAYS_WAITS_ON,
  // Answers whether a satellite's field has reached its tickets; it settles
  // nothing. While its answer is missing every table of the event is parked.
  'fn_get_satellite_qualifier_state',
  // Pure reads of the elimination and balance sweep.
  'fn_ca_tournament_rebuy_window',
  'fn_ca_rebuy_field_depth',
  'fn_ca_read_tournament_balancer_board',
  // Pure reads of the cash hand boundary.
  'fn_cash_seat_moves_pending',
  'fn_nit_status',
  // Takes the next number from one platform-wide counter. A second answer only
  // skips a number, as its caller's own three attempts already do.
  'fn_next_hand_number',
]);

/**
 * Additional verified read-only or GREATEST-monotonic merge RPCs safe for a
 * single immediate socket-reset (`ECONNRESET` / `UND_ERR_SOCKET`) retry when a
 * pooled HTTP/1.1 keep-alive connection was closed by an upstream edge proxy.
 */
const SOCKET_RESET_SAFE_RPCS: ReadonlySet<string> = new Set([
  ...ASK_AGAIN_SAFE_RPCS,
  'ca_member_record_can_subscribe',
  'ca_club_roster_can_subscribe',
  'fn_horse_own_public_history_read_v3',
  'fn_horse_saved_profile_presence',
  'fn_time_bank_allowance_v2',
  'fn_opponent_hud_profiles_read',
  'fn_opponent_hud_profiles_recent',
  'fn_opponent_hud_store_families',
  'fn_opponent_hud_hands_page',
  'fn_opponent_hud_hands_page_v2',
  'fn_opponent_hud_hands_page_v3',
  ...(['format', 'versus', 'extra'] as const).map((kind) => `fn_player_hud_${kind}_profiles_read`),
  'fn_player_hud_trial_hands_used',
  'upsert_horse_mind_stats',
  'upsert_horse_mind_pairs',
  'upsert_horse_mind_stats_scoped',
]);

const SOCKET_RESET_CODES: ReadonlySet<string> = new Set([
  'ECONNRESET',
  'EPIPE',
  'UND_ERR_SOCKET',
  'ECONNABORTED',
]);

const SOCKET_RESET_MESSAGE_RE =
  /\b(?:ECONNRESET|EPIPE|UND_ERR_SOCKET|ECONNABORTED|socket hang up|other side closed|TLS connection was established.*closed)\b/i;

/**
 * True only when `error` (or its nested `.cause` chain) is an explicit TCP/TLS
 * socket reset on a pooled connection — never an AbortError, TimeoutError, or
 * generic un-caused write failure (`new Error('lost acknowledgement')`).
 */
export function isRetryableSocketResetError(error: unknown, callerSignal?: AbortSignal): boolean {
  if (!error || callerSignal?.aborted) return false;
  let cur: unknown = error;
  for (let depth = 0; depth < 5 && cur != null && typeof cur === 'object'; depth++) {
    const e = cur as { name?: unknown; code?: unknown; message?: unknown; cause?: unknown };
    const name = typeof e.name === 'string' ? e.name : '';
    if (name === 'AbortError' || name === 'TimeoutError') return false;
    const msg = typeof e.message === 'string' ? e.message : '';
    if (/supabase_timeout|aborted|timed?\s*out/i.test(msg)) return false;
    const code = typeof e.code === 'string' ? e.code : '';
    if (SOCKET_RESET_CODES.has(code) || SOCKET_RESET_MESSAGE_RE.test(msg)) {
      return true;
    }
    cur = e.cause;
  }
  return false;
}

/**
 * True only for requests guaranteed idempotent on a stale-socket reset:
 * `GET` / `HEAD` reads, `HAND_SAVE_DOORS`, receipt-keyed `KEYED_WRITE_DOORS`,
 * and verified read-only / monotonic `SOCKET_RESET_SAFE_RPCS`.
 */
export function isSafeForSocketResetRetry(
  input: unknown,
  method: string | undefined,
  body?: unknown
): boolean {
  const path = pathOf(input);
  if (!path) return false;
  const rpc = rpcOf(input);
  if (rpc) {
    return (
      SOCKET_RESET_SAFE_RPCS.has(rpc) ||
      HAND_SAVE_DOORS.has(rpc) ||
      keyedWrite(input, body) !== undefined
    );
  }
  const verb = (method ?? 'GET').toUpperCase();
  return verb === 'GET' || verb === 'HEAD';
}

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
 * an event's authority, a cash table's critical scope or a table's own loop. Some doors are
 * always waited on by the table that sent them.
 */
export function mayAskAgain(
  input: unknown,
  method: string | undefined,
  tableIsWaiting: boolean,
  body?: unknown
): boolean {
  const path = pathOf(input);
  if (path === null || !path.startsWith('/rest/v1/')) return false;
  const rpc = RPC_PATH.exec(path)?.[1];
  if (rpc !== undefined)
    return (
      DOORS_A_TABLE_ALWAYS_WAITS_ON.has(rpc) ||
      HAND_SAVE_DOORS.has(rpc) ||
      keyedWrite(input, body) !== undefined ||
      (tableIsWaiting && ASK_AGAIN_SAFE_RPCS.has(rpc))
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
  /** How much of `elapsedMs` the engine's own event loop was stalled (eventLoopStall.ts). */
  loopStalledMs: number;
}

/**
 * Send the request; while its reply is late, send a copy. Resolves with the
 * original's answer whatever it is, or with the first copy that succeeds.
 * Rejects only when nothing is left that could answer. Every request still
 * open when this settles is aborted and stops counting as in flight.
 *
 * With `saved` (a hand save, a purchase, a seat move) the first answer that says "saved" wins, whoever
 * gave it. A refusal waits for every open copy. If none says "saved", the
 * original's refusal is the answer only when every copy also answered; when a
 * copy's outcome is unknown, so is the save's, and the caller sends it again.
 */
export function askAgainWhenTheReplyIsLate(
  send: (signal: AbortSignal, onDispatched: () => void) => Promise<Response>,
  parent: AbortSignal,
  saved?: SavedAnswer,
  askAgainAt: readonly number[] = LATE_REPLY_ASK_AGAIN_AT_MS,
  shouldSuppressCongestedCopy?: (copyIndex: number) => boolean
): Promise<AnsweredRequest> {
  return new Promise<AnsweredRequest>((resolve, reject) => {
    const open = new Map<AbortController, () => void>();
    const timers = new Set<ReturnType<typeof setTimeout>>();
    let settled = false;
    let originalError: unknown;
    let originalRefusal: AnsweredRequest | undefined;
    let copyError: unknown;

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

    /** A saving request answered something other than "saved", or one of its copies died. */
    const settleUnsaved = (): void => {
      if (open.size > 0) return;
      const refusal = originalRefusal;
      if (refusal !== undefined && copyError === undefined) settle(() => resolve(refusal));
      else settle(() => reject(originalError ?? copyError ?? new Error('save_outcome_unknown')));
    };

    const launch = (isCopy: boolean): void => {
      const controller = new AbortController();
      // The clock is the database's, not the queue's: it restarts when the
      // request leaves for the gateway. Time parked behind the event's own
      // calls is never reported as a slow answer (Nightly 35K, 2026-12-30).
      let startedAt = performance.now();
      let stallAtStart = eventLoopStallClock.stalledMs();
      const onDispatched = (): void => {
        startedAt = performance.now();
        stallAtStart = eventLoopStallClock.stalledMs();
      };
      if (isCopy) copiesInFlight++;
      const close = (): void => {
        if (open.delete(controller) && isCopy) copiesInFlight--;
      };
      open.set(controller, close);
      let sent: Promise<Response>;
      try {
        sent = send(AbortSignal.any([parent, controller.signal]), onDispatched);
      } catch (error) {
        sent = Promise.reject(error);
      }
      sent.then(
        async (response) => {
          if (saved !== undefined) {
            const elapsedMs = performance.now() - startedAt;
            const loopStalledMs = eventLoopStallClock.stalledSince(stallAtStart);
            const isSaved = await saved(response);
            close();
            if (settled) return;
            if (!isSaved) {
              if (!isCopy) originalRefusal = { response, elapsedMs, loopStalledMs };
              settleUnsaved();
              return;
            }
            settle(() => {
              if (isCopy) count('copy_won');
              resolve({ response, elapsedMs, loopStalledMs });
            });
            return;
          }
          close();
          if (isCopy && response.status >= 400) {
            // Only the original may refuse. If it already failed, that failure
            // is what the caller hears.
            if (open.size === 0) settle(() => reject(originalError));
            return;
          }
          settle(() => {
            if (isCopy) count('copy_won');
            resolve({
              response,
              elapsedMs: performance.now() - startedAt,
              loopStalledMs: eventLoopStallClock.stalledSince(stallAtStart),
            });
          });
        },
        (error: unknown) => {
          close();
          if (!isCopy) originalError = error;
          else copyError = error;
          if (saved !== undefined) {
            settleUnsaved();
            return;
          }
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
    askAgainAt.forEach((at, copyIndex) => {
      const timer = setTimeout(() => {
        timers.delete(timer);
        if (settled) return;
        if (
          copiesInFlight >= LATE_REPLY_MAX_COPIES_IN_FLIGHT ||
          shouldSuppressCongestedCopy?.(copyIndex) === true
        ) {
          count('capped');
          return;
        }
        count('asked');
        launch(true);
      }, at);
      timers.add(timer);
    });
  });
}
