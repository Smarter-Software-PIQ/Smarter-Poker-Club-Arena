import { supabase } from '../lib/supabase';
import { isUUID } from '../utils/clubIdResolver';
import { runWithRequestDeadline } from '../utils/requestDeadline';

export interface PromoIntegrityCase {
  case_id: string;
  created_at: string;
  held: number;
  original_amount?: number;
  can_release: boolean;
  review_club_id: string;
  reason: string;
  evidence: Record<string, unknown> | null;
}
export interface PromoIntegrityReview {
  cases: PromoIntegrityCase[];
  wallet_held: number;
  agent_held: number;
}
function amount(value: unknown): number {
  if (
    !['number', 'string'].includes(typeof value) ||
    (typeof value === 'string' && value.trim() === '') ||
    !Number.isFinite(Number(value)) ||
    Number(value) < 0
  )
    throw new Error('Source Review Amount Is Unavailable');
  return Number(value);
}
export function parsePromoIntegrityReview(
  raw: unknown,
  clubId: string,
  userId: string
): PromoIntegrityReview {
  if (!raw || typeof raw !== 'object') throw new Error('Source Review Is Unavailable');
  const row = raw as Record<string, unknown>;
  if (
    row.success !== true ||
    row.club_id !== clubId ||
    row.user_id !== userId ||
    !Array.isArray(row.cases)
  )
    throw new Error('Source Review Could Not Be Read');
  const cases = row.cases.map((item: unknown): PromoIntegrityCase => {
    if (!item || typeof item !== 'object') throw new Error('Source Review Case Is Unavailable');
    const record = item as Record<string, unknown>;
    if (
      !isUUID(record.case_id as string) ||
      !isUUID(record.review_club_id as string) ||
      typeof record.created_at !== 'string' ||
      !Number.isFinite(Date.parse(record.created_at)) ||
      record.status !== 'pending_review' ||
      typeof record.can_release !== 'boolean' ||
      typeof record.reason !== 'string' ||
      (record.evidence !== null &&
        (!record.evidence || typeof record.evidence !== 'object' || Array.isArray(record.evidence)))
    )
      throw new Error('Source Review Case Is Unavailable');
    return {
      case_id: record.case_id as string,
      review_club_id: record.review_club_id as string,
      created_at: record.created_at,
      held: amount(record.held),
      original_amount:
        record.original_amount === undefined ? undefined : amount(record.original_amount),
      can_release: record.can_release,
      reason: record.reason,
      evidence: record.evidence as Record<string, unknown> | null,
    };
  });
  if (new Set(cases.map((item) => item.case_id)).size !== cases.length)
    throw new Error('Source Review Contains Duplicate Cases');
  return { cases, wallet_held: amount(row.wallet_held), agent_held: amount(row.agent_held) };
}
export async function readPromoIntegrityReview(
  clubId: string,
  userId: string,
  signal?: AbortSignal
) {
  if (!isUUID(clubId) || !isUUID(userId)) throw new Error('Choose A Member To Review');
  const { data, error } = await runWithRequestDeadline(
    (requestSignal) =>
      supabase
        .rpc('fn_ca_promo_integrity_read', { p_club: clubId, p_user: userId })
        .abortSignal(requestSignal),
    { signal }
  );
  if (error) throw error;
  return parsePromoIntegrityReview(data, clubId, userId);
}
export async function releasePromoIntegrityCase(caseId: string, reason: string) {
  if (!isUUID(caseId) || reason.trim().length < 1 || reason.trim().length > 500)
    throw new Error('A Case And A Review Reason Are Required');
  const { data, error } = await runWithRequestDeadline((signal) =>
    supabase
      .rpc('fn_ca_promo_integrity_release', { p_case: caseId, p_reason: reason.trim() })
      .abortSignal(signal)
  );
  if (error) throw error;
  if (data?.success !== true || data.case_id !== caseId)
    throw new Error(data?.error || 'Source Review Could Not Be Confirmed');
  return data;
}

export interface ChipDumpAssociation {
  associated: boolean;
  friends_associated: boolean;
  referrals_associated: boolean;
  friends: string;
  referrals: string;
  summary: string;
  items: string[];
}

export interface ChipDumpHandReplayPayload {
  row: Record<string, unknown>;
  private_hole_cards: Record<string, unknown[]>;
  discarded_cards: Record<string, unknown>;
}

export interface ChipDumpReview {
  case_id: string;
  hand_id?: string | null;
  club_id: string;
  club_name: string | null;
  table_name: string | null;
  loser_id: string;
  loser: string | null;
  winner_id: string;
  winner: string | null;
  amount: number;
  promo_before: number | null;
  promo_lost?: number | null;
  held: number;
  created_at: string;
  status: 'pending' | 'released' | 'confirmed';
  decided_at: string | null;
  between_them: { case_id: string; created_at: string; loser_id: string; amount: number }[];
  association?: ChipDumpAssociation | null;
  hand_replay?: ChipDumpHandReplayPayload | null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function parseChipDumpAssociation(raw: unknown): ChipDumpAssociation | null {
  if (!isPlainRecord(raw)) return null;
  return {
    associated: raw.associated === true,
    friends_associated: raw.friends_associated === true,
    referrals_associated: raw.referrals_associated === true,
    friends: typeof raw.friends === 'string' && raw.friends.trim() ? raw.friends.trim() : 'No',
    referrals:
      typeof raw.referrals === 'string' && raw.referrals.trim() ? raw.referrals.trim() : 'No',
    summary:
      typeof raw.summary === 'string' && raw.summary.trim()
        ? raw.summary.trim()
        : raw.associated === true
          ? 'Associated'
          : 'No Friend Or Referral Association Found',
    items: Array.isArray(raw.items)
      ? raw.items.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
      : [],
  };
}

function parseChipDumpHandReplay(raw: unknown): ChipDumpHandReplayPayload | null {
  if (!isPlainRecord(raw) || !isPlainRecord(raw.row)) return null;
  const privateCards: Record<string, unknown[]> = {};
  if (isPlainRecord(raw.private_hole_cards)) {
    for (const [uid, cards] of Object.entries(raw.private_hole_cards)) {
      if (Array.isArray(cards)) privateCards[uid] = cards;
    }
  }
  const discardedCards: Record<string, unknown> = isPlainRecord(raw.discarded_cards)
    ? raw.discarded_cards
    : {};
  return {
    row: raw.row,
    private_hole_cards: privateCards,
    discarded_cards: discardedCards,
  };
}

/** The one hand a chip dump message is about. The server decides who may read it. */
export async function readChipDumpReview(caseId: string, signal?: AbortSignal) {
  if (!isUUID(caseId)) throw new Error('This Review Is Not Available To You');
  const { data, error } = await runWithRequestDeadline(
    (requestSignal) =>
      supabase.rpc('fn_ca_chip_dump_review', { p_case: caseId }).abortSignal(requestSignal),
    { signal }
  );
  if (error) throw error;
  if (data?.success !== true || data.case_id !== caseId)
    throw new Error(data?.error || 'This Review Could Not Be Read');
  if (
    !['pending', 'released', 'confirmed'].includes(data.status) ||
    !Array.isArray(data.between_them)
  )
    throw new Error('This Review Could Not Be Read');
  return {
    ...data,
    amount: amount(data.amount),
    held: amount(data.held),
    promo_before: data.promo_before == null ? null : amount(data.promo_before),
    promo_lost: data.promo_lost == null ? null : amount(data.promo_lost),
    association: parseChipDumpAssociation(data.association),
    hand_replay: parseChipDumpHandReplay(data.hand_replay),
  } as ChipDumpReview;
}
/** The chips stay on hold for good. A release can still undo it. */
export async function confirmChipDump(caseId: string) {
  if (!isUUID(caseId)) throw new Error('This Review Is Not Available To You');
  const { data, error } = await runWithRequestDeadline((signal) =>
    supabase.rpc('fn_ca_chip_dump_confirm', { p_case: caseId }).abortSignal(signal)
  );
  if (error) throw error;
  if (data?.success !== true || data.case_id !== caseId)
    throw new Error(data?.error || 'The Decision Could Not Be Saved');
}
