import { exactChipFigure } from '../utils/cashierAmount';

export function memberClaimRpc(role: string) {
  return role === 'owner' ? 'fn_owner_wallet_claim_back' : 'fn_club_wallet_claim_back';
}

export interface OwnerClaimReceipt {
  collected_amount?: number | string;
  outstanding_amount?: number | string;
  cancelled_amount?: number | string;
  collected_amount_text?: string;
  outstanding_amount_text?: string;
  cancelled_amount_text?: string;
  pending_reason?: string | null;
  promo_restricted_amount?: number | string | null;
  earlier_open_claims?: number | string | null;
  earlier_open_outstanding?: number | string | null;
  promo_locks_released?: number | string | null;
  last_error?: string | null;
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
  const queuedOnly = collectedCents === 0n && outstandingCents > 0n && releasedCents === 0n;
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
export const CLAIM_SOURCE_LABELS: Record<ClaimSource, string> = {
  player_wallet: 'Player Wallet',
  agent_wallet: 'Agent Wallet',
  promo_wallet: 'Agent Promo Wallet',
  member_promo_wallet: 'Member Promo Wallet',
};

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
