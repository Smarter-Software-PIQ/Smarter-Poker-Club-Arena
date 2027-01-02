export type TournamentPurchaseRequest = {
  p_tournament_id: string;
  p_user_id: string;
  p_rebuy_type: 'rebuy' | 'reentry' | 'addon';
  p_cost: number;
  p_chips: number;
  p_current_level: number;
  p_client_token: string | null;
};
type Scope = { tournamentId: string; userId: string; kind: 'rebuy' | 'addon'; token?: string };
type Intent = { version: 1; state: 'pending' | 'resolved'; request: TournamentPurchaseRequest };
const running = new Map<string, Promise<unknown>>();
const prefix = 'ca:tournament-purchase:v1:';

/** Fresh build/validation failed before any recoverable intent was published. */
export class TournamentPurchaseNotSubmittedError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : 'The Tournament Purchase Was Not Submitted.');
    this.name = 'TournamentPurchaseNotSubmittedError';
  }
}

// The entry cap aborts the transaction. A generic P0001, a timeout or
// a missing receipt cannot establish this outcome.
export class TournamentPromoRefusal extends Error {
  readonly name = 'TournamentPromoRefusal';
  constructor(
    message: string,
    /** Also carries every other plain refusal (tournamentPurchaseRefusal). */
    readonly reason: string = 'promo_only_entry_cap'
  ) {
    super(message);
  }
}

type PlainRefusal = readonly [pattern: RegExp, reason: string, words: string];

const ADD_ON_REFUSALS: readonly PlainRefusal[] = [
  [
    /^Add-on already taken/i,
    'already_taken',
    'You Already Have The Add-On In This Tournament. You Were Not Charged Again.',
  ],
  [
    /^Add-On Period Is Closed/i,
    'period_closed',
    'The Add-On Period Has Ended. No Chips Were Charged.',
  ],
  [/^Price mismatch/i, 'price_changed', 'The Add-On Price Has Changed. No Chips Were Charged.'],
  [
    /^(No Live Seat For This addon|Add-on requires (exactly )?one |Only one live positive tournament entry)/i,
    'no_live_seat',
    'You Need A Seat And Chips In This Tournament To Add On. No Chips Were Charged.',
  ],
  [
    /^Add-ons are not offered/i,
    'not_offered',
    'This Tournament Does Not Offer An Add-On. No Chips Were Charged.',
  ],
];

const REBUY_REFUSALS: readonly PlainRefusal[] = [
  [
    /^Rebuy or re-entry decision window has closed/i,
    'decision_window_closed',
    'Your Time To Buy Back In Has Run Out. No Chips Were Charged.',
  ],
  [
    /^(Rebuy period is closed|Tournament is not accepting (chip purchases|rebuys))/i,
    'period_closed',
    'This Tournament Is No Longer Taking Rebuys Or Re-Entries. No Chips Were Charged.',
  ],
  [
    /^(Rebuy|Re-entry) limit reached/i,
    'limit_reached',
    'You Have Used Every Rebuy Or Re-Entry In This Tournament. No Chips Were Charged.',
  ],
  [
    /^(Rebuys|Re-entries) are not offered/i,
    'not_offered',
    'This Tournament Does Not Offer Rebuys Or Re-Entries. No Chips Were Charged.',
  ],
  [
    /^(Stack too high for a rebuy|Only the exact unpaid zero-stack entry|A Re-Entry Starts A New Stack)/i,
    'still_has_chips',
    'You Can Only Buy Back In After Your Chips Are Gone. No Chips Were Charged.',
  ],
  [
    /^(Finishing Place Already Paid|Bubble Protection Already Paid)/i,
    'already_paid',
    'Your Finish In This Tournament Has Already Been Paid. No Chips Were Charged.',
  ],
];

/**
 * A tournament purchase the database refused for a reason a player can read
 * (2026-12-27).
 *
 * In the 100 Chip Mystery Bounty of December 26 the one person at the add-on
 * break was refused three times and told "Add-On Not Confirmed. Retry To Check
 * The Same Purchase." each time; the same night a player whose time to rebuy had
 * run out was told his rebuy was not confirmed. These raises roll the purchase
 * back, so the answer is final. Anything not named here stays unconfirmed: a
 * busy lock, a timeout or an unknown error proves nothing.
 *
 * Only for a first request that was itself answered. While an earlier copy is
 * unanswered it may still commit, and "No Chips Were Charged" could be false.
 */
export function tournamentPurchaseRefusal(
  error: unknown,
  kind: Scope['kind']
): TournamentPromoRefusal | null {
  const { code, message } = (error ?? {}) as Record<string, unknown>;
  if (!code || typeof message !== 'string') return null;
  const short = /^Insufficient club chips: need ([\d.]+), have ([\d.]+)/i.exec(message);
  if (short) {
    const chips = (value: string) => Number(value).toLocaleString('en-US');
    const what = kind === 'addon' ? 'Add-On' : 'Buy-Back';
    return new TournamentPromoRefusal(
      `This ${what} Costs ${chips(short[1])} Chips And You Have ${chips(short[2])}. No Chips Were Charged.`,
      'insufficient_chips'
    );
  }
  const known = (kind === 'addon' ? ADD_ON_REFUSALS : REBUY_REFUSALS).find(([pattern]) =>
    pattern.test(message)
  );
  return known ? new TournamentPromoRefusal(known[2], known[1]) : null;
}

export function tournamentPromoRefusal(error: unknown): TournamentPromoRefusal | null {
  const { code, hint } = (error ?? {}) as Record<string, unknown>;
  if (code !== 'P0001' || hint !== 'promo_only_entry_cap') return null;
  // The policy prohibits this cap. Never tell a player to deposit or retry
  // if an older database refuses the purchase during a release.
  return new TournamentPromoRefusal(
    'Promo Chips Were Refused In Error. No Chips Were Charged. Please Contact Support.'
  );
}

function read(raw: string | null, scope: Scope): Intent | null {
  if (raw === null) return null;
  const value = JSON.parse(raw) as Intent;
  const r = value?.request;
  if (
    value?.version !== 1 ||
    !['pending', 'resolved'].includes(value.state) ||
    !r ||
    r.p_tournament_id !== scope.tournamentId ||
    r.p_user_id !== scope.userId ||
    !(scope.kind === 'addon'
      ? r.p_rebuy_type === 'addon'
      : ['rebuy', 'reentry'].includes(r.p_rebuy_type)) ||
    !Number.isFinite(r.p_cost) ||
    r.p_cost < 0 ||
    !Number.isFinite(r.p_chips) ||
    r.p_chips <= 0 ||
    !Number.isInteger(r.p_current_level) ||
    r.p_current_level < 0 ||
    !(scope.kind === 'addon'
      ? r.p_client_token === null
      : typeof r.p_client_token === 'string' && r.p_client_token.trim().length > 0)
  )
    throw new Error('The Saved Tournament Purchase Could Not Be Verified.');
  return value;
}
function same(a: Intent | null, b: Intent): boolean {
  return a !== null && JSON.stringify(a.request) === JSON.stringify(b.request);
}

/** Persist the exact receipt-bound payload before I/O, including the original level. */
export function withTournamentPurchaseIntent<T>(
  scope: Scope,
  build: () => Promise<TournamentPurchaseRequest>,
  submit: (request: TournamentPurchaseRequest) => Promise<T>
): Promise<T> {
  const key = prefix + scope.userId + ':' + scope.tournamentId + ':' + scope.kind;
  const active = running.get(key);
  if (active) return active as Promise<T>;
  const work = (async () => {
    if (!globalThis.navigator?.locks || !globalThis.crypto?.randomUUID) {
      throw new Error('This Browser Cannot Safely Save The Tournament Purchase.');
    }
    const storage = globalThis.localStorage;
    const session = globalThis.sessionStorage;
    const invokedRaw = storage.getItem(key);
    return navigator.locks.request(key, async () => {
      const currentRaw = storage.getItem(key);
      const current = read(currentRaw, scope);
      const own = read(session.getItem(key), scope);
      const invoked = read(invokedRaw, scope);
      // This tab's uncertain response wins even if another tab has since
      // acknowledged it and begun a later purchase.
      let intent =
        own?.state === 'pending'
          ? own
          : invoked?.state === 'pending'
            ? invoked
            : current?.state === 'pending'
              ? current
              : null;
      if (
        !intent &&
        current &&
        (scope.kind === 'addon' ||
          currentRaw !== invokedRaw ||
          (scope.token !== undefined && current.request.p_client_token === scope.token.trim()))
      ) {
        intent = current;
      }
      const fresh = intent === null;
      if (!intent) {
        try {
          const request = await build();
          request.p_client_token =
            scope.kind === 'addon' ? null : scope.token?.trim() || crypto.randomUUID();
          intent = read(JSON.stringify({ version: 1, state: 'pending', request }), scope)!;
        } catch (error) {
          throw new TournamentPurchaseNotSubmittedError(error);
        }
      }
      intent = { ...intent, state: 'pending' };
      const pending = JSON.stringify(intent);
      // Session storage retains this tab's original request if shared storage
      // advances while its response is unknown. Both writes precede the RPC.
      // Once published, another queued tab may submit it even if this tab's
      // readback fails. Persistence failures must therefore remain unknown.
      session.setItem(key, pending);
      if (session.getItem(key) !== pending)
        throw new Error('The Tournament Purchase Could Not Be Saved.');
      if (!current || fresh || same(current, intent)) {
        storage.setItem(key, pending);
        if (storage.getItem(key) !== pending)
          throw new Error('The Tournament Purchase Could Not Be Saved.');
      }
      let stack: T;
      try {
        stack = await submit({ ...intent.request });
      } catch (error) {
        if (error instanceof TournamentPromoRefusal) {
          // A refused quote must not bind a later prompt to this price or level.
          // Never remove another tab's request or a confirmed receipt.
          for (const store of [session, storage]) {
            try {
              if (store.getItem(key) === pending) store.removeItem(key);
            } catch {
              // Storage can become unavailable. Preserve the authoritative refusal.
            }
          }
        }
        throw error;
      }
      // submit validates the database receipt before returning. Storage cleanup
      // failure cannot turn a confirmed charge into a new operation.
      try {
        const resolved = JSON.stringify({ ...intent, state: 'resolved' });
        session.setItem(key, resolved);
        if (same(read(storage.getItem(key), scope), intent)) storage.setItem(key, resolved);
      } catch {
        return stack;
      }
      return stack;
    });
  })();
  running.set(key, work);
  const cleanup = () => {
    if (running.get(key) === work) running.delete(key);
  };
  void work.then(cleanup, cleanup);
  return work;
}

/**
 * Read a verified locally persisted resolved Add-On receipt for this player and
 * tournament so a hard refresh mid-break immediately hydrates "Add-On Confirmed"
 * before server standings finish loading. Callers must still reconcile against
 * authoritative `tournament_players.add_on` once loaded.
 */
export function readResolvedAddOnReceipt(
  tournamentId: string,
  userId: string
): { chips: number } | null {
  if (!tournamentId || !userId) return null;
  const scope: Scope = { tournamentId, userId, kind: 'addon' };
  const key = prefix + userId + ':' + tournamentId + ':addon';
  for (const store of [() => globalThis.sessionStorage, () => globalThis.localStorage]) {
    try {
      const storage = store();
      if (!storage) continue;
      const parsed = read(storage.getItem(key), scope);
      if (parsed?.state === 'resolved' && parsed.request.p_chips > 0) {
        return { chips: parsed.request.p_chips };
      }
    } catch {
      /* Corrupt or unavailable storage falls back cleanly to server state. */
    }
  }
  return null;
}

/** Clear a stale local resolved Add-On receipt once the server contradicts it. */
export function clearResolvedAddOnReceipt(tournamentId: string, userId: string): void {
  if (!tournamentId || !userId) return;
  const scope: Scope = { tournamentId, userId, kind: 'addon' };
  const key = prefix + userId + ':' + tournamentId + ':addon';
  for (const store of [() => globalThis.sessionStorage, () => globalThis.localStorage]) {
    try {
      const storage = store();
      if (!storage) continue;
      const parsed = read(storage.getItem(key), scope);
      if (parsed?.state === 'resolved') {
        storage.removeItem(key);
      }
    } catch {
      /* Ignore storage removal errors. */
    }
  }
}
