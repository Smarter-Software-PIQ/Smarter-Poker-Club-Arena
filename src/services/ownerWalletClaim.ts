import { exactChipFigure } from '../utils/cashierAmount';

export function memberClaimRpc(role: string) {
  return role === 'owner' ? 'fn_owner_wallet_claim_back' : 'fn_club_wallet_claim_back';
}

export interface OwnerClaimReceipt {
  code?: string | null;
  collected_amount?: number | string;
  outstanding_amount?: number | string;
  cancelled_amount?: number | string;
  collected_amount_text?: string;
  outstanding_amount_text?: string;
  cancelled_amount_text?: string;
  pending_reason?: string | null;
  promo_restricted_amount?: number | string | null;
  promo_locks_released?: number | string | null;
  earlier_open_claims?: number | string | null;
  earlier_open_outstanding?: number | string | null;
  last_error?: string | null;
  existing_op_id?: string | null;
  existing_requested_amount?: number | string | null;
  existing_collected_amount?: number | string | null;
  existing_outstanding_amount?: number | string | null;
  existing_requested_amount_text?: string | null;
  existing_collected_amount_text?: string | null;
  existing_outstanding_amount_text?: string | null;
  existing_opened_at?: string | null;
  existing_actor_is_caller?: boolean | null;
  existing_same_scope?: boolean | null;
}

/** Exact 2-decimal input string free of IEEE-754 float artifacts (e.g. 25.580000000000002 -> "25.58"). */
export function ownerClaimExactInput(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0';
  return value.toFixed(2).replace(/\.00$/, '');
}

// Preserve hundredths across JSON and PostgREST for amounts above the normal cashier range.
export function ownerClaimAmount(input: string, value: number): number | string {
  if (value <= 1e9) return value;
  const [whole, fraction = ''] = input.trim().replace(/,/g, '').split('.');
  return BigInt(whole).toString() + (fraction ? '.' + fraction.padEnd(2, '0') : '');
}

export function ownerClaimCents(input: string | number | undefined): bigint {
  const str = String(input ?? '');
  if (!/^\d+(?:\.\d{1,2})?$/.test(str))
    throw new Error('Claim Receipt Is Incomplete. Retry This Same Claim To Check Its Status.');
  const [whole, fraction = ''] = str.split('.');
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
}

function positiveChipFigure(input: number | string | null | undefined): string | null {
  if (input === null || input === undefined) return null;
  const numeric = Number(input);
  if (!Number.isFinite(numeric) || numeric <= 0) return null;
  return exactChipFigure(input);
}

function positiveCount(input: number | string | null | undefined): number | null {
  if (input === null || input === undefined) return null;
  const count = Math.trunc(Number(input));
  return Number.isFinite(count) && count > 0 ? count : null;
}

export function ownerClaimPendingNote(
  claim: Pick<
    OwnerClaimReceipt,
    | 'pending_reason'
    | 'promo_restricted_amount'
    | 'earlier_open_claims'
    | 'earlier_open_outstanding'
    | 'last_error'
  >
): string {
  if (claim.last_error && claim.last_error.trim()) {
    return `Needs Review: ${claim.last_error.trim()}`;
  }
  const promoAmount = positiveChipFigure(claim.promo_restricted_amount);
  const earlierCount = positiveCount(claim.earlier_open_claims);
  const earlierOutstanding = positiveChipFigure(claim.earlier_open_outstanding);
  switch (claim.pending_reason) {
    case 'promo_restricted':
      return promoAmount
        ? `Waiting On Promo-Locked Chips (${promoAmount} Promo-Locked In Wallet).`
        : 'Waiting On Promo-Locked Chips In This Wallet.';
    case 'earlier_claim_queued':
      if (earlierCount && earlierOutstanding) {
        return `Waiting Behind ${earlierCount} Earlier Pending ${earlierCount === 1 ? 'Claim' : 'Claims'} (${earlierOutstanding} Remaining) On This Wallet.`;
      }
      if (earlierCount) {
        return `Waiting Behind ${earlierCount} Earlier Pending ${earlierCount === 1 ? 'Claim' : 'Claims'} On This Wallet.`;
      }
      return 'Waiting Behind An Earlier Pending Claim On This Wallet.';
    case 'platform_frozen':
      return 'Waiting For Maintenance Break To End.';
    case 'insufficient_balance':
      return 'Waiting For Chips To Enter This Wallet (For Example, When Seated Table Chips Return).';
    default:
      return '';
  }
}

export function ownerClaimReceipt(
  receipt: OwnerClaimReceipt,
  requested: number | string,
  destination: string
) {
  const collected = receipt.collected_amount_text ?? receipt.collected_amount;
  const outstanding = receipt.outstanding_amount_text ?? receipt.outstanding_amount;
  const released = receipt.cancelled_amount_text ?? receipt.cancelled_amount ?? 0;
  const collectedCents = ownerClaimCents(collected);
  const outstandingCents = ownerClaimCents(outstanding);
  const releasedCents = ownerClaimCents(released);
  if (collectedCents + outstandingCents + releasedCents !== ownerClaimCents(requested)) {
    throw new Error(
      'Claim Totals Could Not Be Verified. Retry This Same Claim To Check Its Status.'
    );
  }
  const base = `Collected ${exactChipFigure(collected!)} Into ${destination}.`;
  const hasOutstanding = outstandingCents > 0n && releasedCents === 0n;
  const queuedOnly = collectedCents === 0n && hasOutstanding;
  const promoAmount = positiveChipFigure(receipt.promo_restricted_amount);
  const earlierCount = positiveCount(receipt.earlier_open_claims);
  const earlierOutstanding = positiveChipFigure(receipt.earlier_open_outstanding);

  let message: string;
  if (releasedCents > 0n) {
    message = `${base} Released ${exactChipFigure(released)}.`;
  } else if (queuedOnly) {
    const due = exactChipFigure(outstanding!);
    if (receipt.pending_reason === 'promo_restricted' && promoAmount) {
      message = `No Available Chips Collected Now (${promoAmount} Promo-Locked In Wallet). ${due} Queued For ${destination} From Future Available Chips.`;
    } else if (receipt.pending_reason === 'earlier_claim_queued') {
      const ahead = earlierCount
        ? earlierOutstanding
          ? `${earlierCount} Earlier Pending ${earlierCount === 1 ? 'Claim' : 'Claims'}, ${earlierOutstanding} Remaining Ahead On This Wallet`
          : `${earlierCount} Earlier Pending ${earlierCount === 1 ? 'Claim' : 'Claims'} Ahead On This Wallet`
        : 'An Earlier Pending Claim Is Ahead On This Wallet';
      message = `No Chips Collected Now (${ahead}). ${due} Queued For ${destination} From Future Available Chips.`;
    } else if (receipt.pending_reason === 'platform_frozen') {
      message = `No Chips Collected During Maintenance. ${due} Queued For ${destination} Once Play Resumes.`;
    } else {
      message = `No Available Chips Collected Now. ${due} Queued For ${destination} From Future Available Chips.`;
    }
  } else if (outstandingCents > 0n) {
    const due = exactChipFigure(outstanding!);
    message =
      receipt.pending_reason === 'promo_restricted' && promoAmount
        ? `${base} ${due} Remains Due From Future Available Chips (${promoAmount} Promo-Locked In Wallet).`
        : `${base} ${due} Remains Due From Future Available Chips.`;
  } else {
    message = base;
  }

  return {
    collected: Number(collected),
    queuedOnly,
    hasOutstanding,
    message,
  };
}

export const OWNER_CLAIM_SOURCES = [
  'player_wallet',
  'agent_wallet',
  'promo_wallet',
  'member_promo_wallet',
] as const;
export type ClaimSource = (typeof OWNER_CLAIM_SOURCES)[number];
export type OwnerClaimWalletSource = ClaimSource | 'club_bank' | 'club_promo_wallet';
export const CLAIM_SOURCE_LABELS: Record<ClaimSource, string> = {
  player_wallet: 'Player Wallet',
  agent_wallet: 'Agent Wallet',
  promo_wallet: 'Agent Promo Wallet',
  member_promo_wallet: 'Member Promo Wallet',
};

/**
 * THE CLAIM FOLLOWS THE CHIPS (incident 2026-12-31).
 *
 * The Claim Back form opened on Player Wallet for every member, whatever that
 * member held. An owner who had just sent 2,500 into a super agent's AGENT
 * wallet opened Claim Back, the form sat on the empty Player Wallet, and the
 * owner claim (which may queue against future chips) queued 2,500 against a
 * wallet holding 0 while the 2,500 sat untouched one wallet over. A queued
 * claim on the wrong wallet is not only a miss: it collects the next chips
 * that enter that wallet, the corrected send included.
 *
 * Chips are claimed from where they are. These two helpers are the only place
 * that decides it; both cashier claim forms read them.
 */
export const CHIP_CLAIM_SOURCES = ['player_wallet', 'agent_wallet'] as const;

type ClaimWalletBalances = Partial<Record<ClaimSource, number>>;

function heldChips(balances: ClaimWalletBalances, wallet: ClaimSource): number | null {
  const value = balances[wallet];
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * The wallet a claim form opens on. The fallback stays when it holds chips or
 * when its figure is unread (an unread wallet is unknown, never empty). When it
 * is known to hold nothing, the form opens on the chip wallet that holds the
 * most. A recent send of the viewer's own to this member outranks both while
 * the wallet it went into still holds chips. Promo wallets are never chosen
 * automatically: promo returns only to a
 * promo wallet, so it is a different claim.
 */
export function preferredClaimSource(
  balances: ClaimWalletBalances,
  fallback: ClaimSource,
  allowed: readonly ClaimSource[],
  recentSendWallet?: string | null
): ClaimSource {
  /* A send of the viewer's own that is still inside its window names the wallet
     it went into. While that wallet still holds chips, that is the claim. */
  const sent = CHIP_CLAIM_SOURCES.find((wallet) => wallet === recentSendWallet);
  if (sent && allowed.includes(sent) && (heldChips(balances, sent) ?? 0) > 0) return sent;
  const held = heldChips(balances, fallback);
  if (held === null || held > 0) return fallback;
  let best: ClaimSource = fallback;
  let bestHeld = 0;
  for (const wallet of CHIP_CLAIM_SOURCES) {
    if (wallet === fallback || !allowed.includes(wallet)) continue;
    const amount = heldChips(balances, wallet);
    if (amount !== null && amount > bestHeld) {
      best = wallet;
      bestHeld = amount;
    }
  }
  return best;
}

/**
 * Another chip wallet of the same member that holds chips while the selected
 * wallet cannot cover the claim. The form names it before any claim is queued.
 */
export function fundedClaimAlternative(
  balances: ClaimWalletBalances,
  selected: ClaimSource,
  requested: number,
  allowed: readonly ClaimSource[]
): { source: ClaimSource; balance: number; selectedBalance: number } | null {
  if (!(CHIP_CLAIM_SOURCES as readonly ClaimSource[]).includes(selected)) return null;
  const selectedBalance = heldChips(balances, selected);
  if (selectedBalance === null) return null;
  const needed = Number.isFinite(requested) && requested > 0 ? requested : 0;
  if (selectedBalance > 0 && selectedBalance >= needed) return null;
  let best: { source: ClaimSource; balance: number; selectedBalance: number } | null = null;
  for (const wallet of CHIP_CLAIM_SOURCES) {
    if (wallet === selected || !allowed.includes(wallet)) continue;
    const amount = heldChips(balances, wallet);
    if (amount !== null && amount > 0 && (!best || amount > best.balance)) {
      best = { source: wallet, balance: amount, selectedBalance };
    }
  }
  return best;
}

/**
 * A CLAIM BACK IS ONE TAP (Dan, 2026-12-31: "TRANSACTIONS SHOULD BE INSTANT AND
 * NOT HAVE ALL THE EXTRA STEPS, OR RELEASE BUTTONS ... AUTO SEND, AUTO TAKE
 * BACK").
 *
 * The plan for one claim, decided from the balances the form has read:
 *   1. take what the chosen wallet holds;
 *   2. take the rest from the member's other chip wallet, when it holds chips;
 *   3. what neither wallet holds is NOT taken later unless the owner asked for
 *      that by name (`waitForChips`). A claim never leaves a silent future
 *      drain behind: that is what stacked 140.69 on one player on 2026-12-11
 *      and what queued 2,500 on an empty wallet on 2026-12-31.
 * There is no confirmation step in any branch. Amounts are whole cents. Promo
 * wallets are never crossed into.
 */
export interface InstantClaimStep {
  source: ClaimSource;
  /** What this step asks the server for. */
  amount: number;
  /** The part of `amount` the wallet does not hold now (waiting claims only). */
  waits: number;
}
export interface InstantClaimPlan {
  steps: InstantClaimStep[];
  /** Chips both wallets hold now that this tap takes. */
  collectNow: number;
  /** Chips left waiting for chips still in play (only when asked for). */
  waits: number;
  /** Chips asked for that no wallet holds and nothing waits for. */
  missing: number;
}

export function planInstantClaim(input: {
  requested: number;
  selected: ClaimSource;
  balances: ClaimWalletBalances;
  allowed: readonly ClaimSource[];
  /** The owner chose to also take the rest when chips return to the wallet. */
  waitForChips: boolean;
  /** False for a claim from the viewer's own wallets: that is one named wallet. */
  crossWallet: boolean;
}): InstantClaimPlan {
  const cents = (value: number) => Math.round(value * 100);
  const chips = (value: number) => value / 100;
  const requested = Math.max(0, cents(input.requested));
  const selectedHeld = cents(heldChips(input.balances, input.selected) ?? 0);
  const fromSelected = Math.min(requested, selectedHeld);
  let rest = requested - fromSelected;
  let other: ClaimSource | null = null;
  let otherHeld = 0;
  if (
    input.crossWallet &&
    rest > 0 &&
    (CHIP_CLAIM_SOURCES as readonly ClaimSource[]).includes(input.selected)
  ) {
    for (const wallet of CHIP_CLAIM_SOURCES) {
      if (wallet === input.selected || !input.allowed.includes(wallet)) continue;
      const held = cents(heldChips(input.balances, wallet) ?? 0);
      if (held > otherHeld) {
        other = wallet;
        otherHeld = held;
      }
    }
  }
  const fromOther = Math.min(rest, otherHeld);
  rest -= fromOther;
  const waits = input.waitForChips ? rest : 0;
  const steps: InstantClaimStep[] = [];
  if (fromSelected > 0) {
    steps.push({
      source: input.selected,
      amount: chips(fromSelected + waits),
      waits: chips(waits),
    });
  }
  if (other && fromOther > 0) steps.push({ source: other, amount: chips(fromOther), waits: 0 });
  if (fromSelected === 0 && waits > 0) {
    steps.push({ source: input.selected, amount: chips(waits), waits: chips(waits) });
  }
  return {
    steps,
    collectNow: chips(fromSelected + fromOther),
    waits: chips(waits),
    missing: chips(rest - waits),
  };
}

/** What one tap will do, before it is tapped. Empty when it is the plain case. */
export function instantClaimPreview(plan: InstantClaimPlan): string {
  const taking = plan.steps
    .filter((step) => step.amount - step.waits > 0)
    .map(
      (step) =>
        `${exactChipFigure(Math.round((step.amount - step.waits) * 100) / 100)} From The ${CLAIM_SOURCE_LABELS[step.source]}`
    );
  const waiting = plan.steps.find((step) => step.waits > 0);
  const parts: string[] = [];
  if (taking.length > 1 || (taking.length === 1 && (waiting || plan.missing > 0))) {
    parts.push(`Takes ${taking.join(' And ')}.`);
  }
  if (waiting) {
    parts.push(
      `${exactChipFigure(waiting.waits)} Is Taken When Chips Return To The ${CLAIM_SOURCE_LABELS[waiting.source]}.`
    );
  }
  if (plan.missing > 0) {
    parts.push(
      taking.length
        ? `${exactChipFigure(plan.missing)} Is Not In Their Wallets.`
        : 'No Chips In Their Wallets To Take.'
    );
  }
  return parts.join(' ');
}

/** One sentence, popup style: where the chips are and where they are not. */
export function claimAlternativeMessage(
  memberName: string,
  selected: ClaimSource,
  alternative: { source: ClaimSource; balance: number; selectedBalance: number }
): string {
  return `${memberName} Holds ${exactChipFigure(alternative.selectedBalance)} In The ${CLAIM_SOURCE_LABELS[selected]} And ${exactChipFigure(alternative.balance)} In The ${CLAIM_SOURCE_LABELS[alternative.source]}.`;
}

export interface OpenOwnerClaimSummary {
  op_id: string;
  club_id?: string | null;
  union_id?: string | null;
  holder_id: string;
  source: OwnerClaimWalletSource;
  destination: string;
  requested_amount: string | number;
  collected_amount: string | number;
  outstanding_amount: string | number;
  requested_amount_text?: string;
  collected_amount_text?: string;
  outstanding_amount_text?: string;
  opened_at: string;
  status: string;
}

function centsOrZero(input: string | number | undefined): bigint {
  try {
    return ownerClaimCents(input);
  } catch {
    const numeric = Number(input);
    if (!Number.isFinite(numeric) || numeric <= 0) return 0n;
    return BigInt(Math.round(numeric * 100));
  }
}

export function isOpenOwnerClaim(
  claim: Pick<OpenOwnerClaimSummary, 'outstanding_amount' | 'outstanding_amount_text' | 'status'>
): boolean {
  if (claim.status === 'cancelled' || claim.status === 'collected') return false;
  return centsOrZero(claim.outstanding_amount_text ?? claim.outstanding_amount) > 0n;
}

export function findOpenOwnerClaim(
  claims: readonly OpenOwnerClaimSummary[],
  target: {
    clubId?: string | null;
    holderId?: string | null;
    source?: string | null;
  }
): OpenOwnerClaimSummary | null {
  if (!target.holderId || !target.source) return null;
  return (
    claims.find((claim) => {
      if (!isOpenOwnerClaim(claim)) return false;
      if (claim.holder_id !== target.holderId || claim.source !== target.source) return false;
      if (target.clubId && claim.club_id && claim.club_id !== target.clubId) return false;
      return true;
    }) ?? null
  );
}

export function summarizeOpenOwnerClaims(claims: readonly OpenOwnerClaimSummary[]): {
  count: number;
  totalOutstandingText: string;
} {
  let count = 0;
  let totalCents = 0n;
  for (const claim of claims) {
    if (!isOpenOwnerClaim(claim)) continue;
    count += 1;
    totalCents += centsOrZero(claim.outstanding_amount_text ?? claim.outstanding_amount);
  }
  const amount =
    (totalCents / 100n).toString() + '.' + (totalCents % 100n).toString().padStart(2, '0');
  return {
    count,
    totalOutstandingText: exactChipFigure(amount),
  };
}

export function isOpenClaimExistsRefusal(
  response: { success?: boolean; code?: string | null } | null | undefined
): boolean {
  return Boolean(response && response.success === false && response.code === 'open_claim_exists');
}

export function ownerClaimOpenWalletMessage(claim: OpenOwnerClaimSummary): string {
  const remaining = exactChipFigure(claim.outstanding_amount_text ?? claim.outstanding_amount);
  return `An Active Claim For ${remaining} Is Already Open On This Wallet. Wait For It To Collect Or Release It Below Before Starting Another.`;
}

/** A newer claim replaces the viewer's own waiting claim on the wallet; it is never a refusal. */
export function ownerClaimReplacesMessage(claim: OpenOwnerClaimSummary): string {
  const remaining = exactChipFigure(claim.outstanding_amount_text ?? claim.outstanding_amount);
  return `Your Waiting Claim For ${remaining} On This Wallet Is Replaced By This One.`;
}

/** An owner can request more than is held. Only quote a shortfall to an exact cent. */
export function ownerClaimQueuePreview(
  requested: string | number,
  available: string | number
): string {
  // A legacy numeric response can be too large to distinguish adjacent hundredths.
  if (
    !/^\d+(?:\.\d{1,2})?$/.test(String(available)) ||
    (typeof available === 'number' && available >= 2 ** 46)
  ) {
    return Number(requested) < Number(available)
      ? ''
      : 'The Receipt Will Show Any Amount Due From Future Available Chips.';
  }
  const due = ownerClaimCents(requested) - ownerClaimCents(available);
  if (due <= 0n) return '';
  const amount = (due / 100n).toString() + '.' + (due % 100n).toString().padStart(2, '0');
  return `At Least ${exactChipFigure(amount)} Will Be Collected From Future Available Chips.`;
}
