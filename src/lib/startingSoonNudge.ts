/*
 * ONE QUIET WORD ABOUT A CHEAP EVENT THAT IS ABOUT TO START (2026-12-31).
 *
 * A registered player is already told their event is starting (the rail's
 * clock toasts, and the server's tournament_reminder pushes). A player who is
 * NOT registered had only the scrolling rail. For a free or small event of
 * their own club or union, five minutes out, they now get one toast with a
 * View button that opens the event's details page.
 *
 * The rules, all decided here and nowhere else:
 *   - only an event costing at most STARTING_SOON_NUDGE_MAX_PRICE, fee included;
 *   - only a player who is not registered in it;
 *   - once per event on this device, and never more than one in any
 *     STARTING_SOON_NUDGE_GAP_MS, whatever the event;
 *   - never while the player is facing action at any table;
 *   - never when the player turned Tournament Starting notifications off, and
 *     never when that could not be read (a nudge is not worth guessing for);
 *   - it moves nothing: the toast's button is the only way to the event.
 * Law: tests/a-prompt-offers-and-never-moves-the-player.law.test.ts.
 */

/** Chips (or the event's own currency), fee included. Owner brief, 2026-12-31. */
export const STARTING_SOON_NUDGE_MAX_PRICE = 5;
/** At most one nudge in any twenty minutes. */
export const STARTING_SOON_NUDGE_GAP_MS = 20 * 60_000;
/** Told from five minutes out; not worth saying inside the last minute. */
export const STARTING_SOON_NUDGE_MAX_LEAD_MS = 5 * 60_000;
export const STARTING_SOON_NUDGE_MIN_LEAD_MS = 60_000;
/** The switch a player turns off under Notifications. */
export const STARTING_SOON_MUTE_KEY = 'tournament_starting';
const STORAGE_KEY = 'ca-starting-soon-nudge-v1';
const REMEMBER_MS = 24 * 60 * 60_000;

export interface NudgeCandidate {
  tournamentId: string;
  name: string;
  /** Entry price with fee. */
  price: number;
  startsAtMs: number;
  registeredByViewer: boolean;
}

export interface NudgeLedger {
  /** Epoch ms of the last nudge shown on this device, any event. */
  lastAt: number;
  /** tournament id -> epoch ms it was shown. */
  seen: Record<string, number>;
}

export const emptyNudgeLedger = (): NudgeLedger => ({ lastAt: 0, seen: {} });

/** `true` muted, `false` not muted, `null` could not tell. */
export type MuteAnswer = boolean | null;

export interface NudgeGate {
  now: number;
  ledger: NudgeLedger;
  facingAction: boolean;
  muted: MuteAnswer;
}

export function isNudgeEligibleEvent(candidate: NudgeCandidate, now: number): boolean {
  if (!candidate.tournamentId || candidate.registeredByViewer) return false;
  if (!Number.isFinite(candidate.price) || candidate.price < 0) return false;
  if (candidate.price > STARTING_SOON_NUDGE_MAX_PRICE) return false;
  const lead = candidate.startsAtMs - now;
  return lead >= STARTING_SOON_NUDGE_MIN_LEAD_MS && lead <= STARTING_SOON_NUDGE_MAX_LEAD_MS;
}

/**
 * The one event to mention now, or null. Soonest first, cheapest on a tie.
 * Facing action only postpones: the same event is offered again on a later
 * look while it is still inside its window.
 */
export function pickStartingSoonNudge(
  candidates: readonly NudgeCandidate[],
  gate: NudgeGate
): NudgeCandidate | null {
  const { now, ledger, facingAction, muted } = gate;
  if (!Number.isFinite(now) || muted !== false || facingAction) return null;
  if (ledger.lastAt > 0 && now - ledger.lastAt < STARTING_SOON_NUDGE_GAP_MS) return null;
  const open = candidates
    .filter((c) => isNudgeEligibleEvent(c, now) && ledger.seen[c.tournamentId] === undefined)
    .sort(
      (a, b) =>
        a.startsAtMs - b.startsAtMs ||
        a.price - b.price ||
        a.tournamentId.localeCompare(b.tournamentId)
    );
  return open[0] ?? null;
}

export function recordNudge(ledger: NudgeLedger, tournamentId: string, now: number): NudgeLedger {
  const seen: Record<string, number> = {};
  for (const [id, at] of Object.entries(ledger.seen)) {
    if (Number.isFinite(at) && now - at < REMEMBER_MS) seen[id] = at;
  }
  seen[tournamentId] = now;
  return { lastAt: now, seen };
}

export function nudgeMessage(candidate: NudgeCandidate, now: number): string {
  const minutes = Math.max(1, Math.round((candidate.startsAtMs - now) / 60_000));
  const cost =
    candidate.price <= 0 ? 'Free To Enter' : `${candidate.price.toLocaleString('en-US')} To Enter`;
  return `${candidate.name} Starts In ${minutes} Min, ${cost}`;
}

type Store = Pick<Storage, 'getItem' | 'setItem'>;

function deviceStore(): Store | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** Per player, so a second account on the same phone has its own record. */
export function readNudgeLedger(userId: string, store: Store | null = deviceStore()): NudgeLedger {
  try {
    const parsed = JSON.parse(store?.getItem(`${STORAGE_KEY}:${userId}`) ?? 'null');
    if (!parsed || typeof parsed !== 'object') return emptyNudgeLedger();
    const seen: Record<string, number> = {};
    for (const [id, at] of Object.entries((parsed as NudgeLedger).seen ?? {})) {
      if (typeof at === 'number' && Number.isFinite(at)) seen[id] = at;
    }
    const lastAt = Number((parsed as NudgeLedger).lastAt);
    return { lastAt: Number.isFinite(lastAt) ? lastAt : 0, seen };
  } catch {
    return emptyNudgeLedger();
  }
}

export function writeNudgeLedger(
  userId: string,
  ledger: NudgeLedger,
  store: Store | null = deviceStore()
): void {
  try {
    store?.setItem(`${STORAGE_KEY}:${userId}`, JSON.stringify(ledger));
  } catch {
    // A full or blocked store only means this tab's memory is the record.
  }
}

/**
 * Is the player facing action at any table on this screen? Read from what the
 * table itself paints: the open table's action bar, and a background tab that
 * is marked as the player's turn.
 */
export function isFacingAction(
  root: Pick<Document, 'querySelector'> | null = typeof document === 'undefined' ? null : document
): boolean {
  if (!root) return false;
  return root.querySelector('.action-panel--active, .table-tab-bar__tab--turn') !== null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Whose events the starting-soon read asks for: the player's own clubs, and
 * the unions those clubs play in (a union's events are booked on the union).
 * Anything that is not an id is left out rather than written into a filter.
 */
export function startingSoonScopeFilter(
  clubIds: readonly string[],
  unionIds: readonly string[]
): string {
  const clubs = clubIds.filter((id) => UUID.test(id));
  const unions = unionIds.filter((id) => UUID.test(id));
  return [
    `club_id.in.(${clubs.join(',')})`,
    unions.length > 0 ? `union_id.in.(${unions.join(',')})` : null,
  ]
    .filter(Boolean)
    .join(',');
}
