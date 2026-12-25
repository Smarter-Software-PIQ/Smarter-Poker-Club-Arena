/**
 * ONE ANSWER behind the lobby's reward count and the Club Promotions page.
 *
 * The count on the lobby button and the rows under "Ready For You" both come from
 * `readyOffers(answer)`, on one server read (fn_club_promo_ready). They used
 * to be a fixed sentence and six separate reads, which could not agree.
 */
import { supabase } from './supabase';
import {
  campaignIsReady,
  normaliseCampaigns,
  normalisePayouts,
  normaliseRequests,
  normaliseResults,
  type DepositRequests,
  type PromoCampaign,
  type PromoResult,
  type RecentPayout,
} from './promoCampaigns';

export type ReferralState =
  | 'paid'
  | 'earned'
  | 'waiting_phone'
  | 'waiting_email'
  | 'waiting_app'
  | 'waiting_join'
  | 'not_counted';

export interface ReferralFriend {
  id: string;
  name: string;
  state: ReferralState;
  reason: string | null;
}

export interface ReferralStatus {
  offered: boolean;
  closed: string | null;
  amount: number;
  playThrough: number | null;
  monthlyLimit: number;
  paidThisMonth: number;
  claim: string | null;
  friends: ReferralFriend[];
}

export interface ClubPromoReady {
  verifyPhone: boolean;
  verifyEmail: boolean;
  welcomeSpin: boolean;
  bonusSpin: boolean;
  bankrollChallenge: boolean;
  referral: ReferralStatus | null;
  /** The promo engine's offers, in the order the server ranks them. */
  campaigns: PromoCampaign[];
  /** The parts the server could not read. Never folded into "nothing here". */
  failed: string[];
}

export type ReadyOffer = 'claim' | 'welcome_spin' | 'bonus_spin' | 'verify_phone' | 'verify_email';

const STATES: ReadonlySet<string> = new Set([
  'paid',
  'earned',
  'waiting_phone',
  'waiting_email',
  'waiting_app',
  'waiting_join',
  'not_counted',
]);

type Raw = Record<string, unknown>;
const isRecord = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);

export function normaliseReferral(raw: unknown): ReferralStatus | null {
  if (!isRecord(raw)) return null;
  const amount = Number(raw.amount);
  const multiplier = Number(raw.play_through);
  return {
    offered: raw.offered === true && amount > 0,
    closed: typeof raw.closed === 'string' ? raw.closed : null,
    amount: amount > 0 ? amount : 0,
    playThrough: multiplier > 0 ? multiplier : null,
    monthlyLimit: Number(raw.monthly_limit) || 0,
    paidThisMonth: Number(raw.paid_this_month) || 0,
    claim: typeof raw.claim === 'string' ? raw.claim : null,
    friends: (Array.isArray(raw.friends) ? raw.friends : [])
      .filter(isRecord)
      .filter((f) => typeof f.id === 'string' && STATES.has(String(f.state)))
      .map((f) => ({
        id: String(f.id),
        name: typeof f.name === 'string' && f.name.trim() ? f.name : 'New Player',
        state: f.state as ReferralState,
        reason: typeof f.reason === 'string' ? f.reason : null,
      })),
  };
}

export function normaliseReady(raw: unknown): ClubPromoReady {
  if (!isRecord(raw)) throw new Error('Club Promotions Unavailable');
  return {
    verifyPhone: raw.verify_phone === true,
    verifyEmail: raw.verify_email === true,
    welcomeSpin: raw.welcome_spin === true,
    bonusSpin: raw.bonus_spin === true,
    bankrollChallenge: raw.bankroll_challenge === true,
    referral: normaliseReferral(raw.referral),
    campaigns: normaliseCampaigns(raw.campaigns),
    failed: Array.isArray(raw.failed) ? raw.failed.map(String) : [],
  };
}

/** The server answers part by part. A part it could not read keeps the last
 *  answer it gave, so a stumble never looks like a reward that went away. */
export function keepUnread(
  prior: ClubPromoReady | undefined,
  next: ClubPromoReady
): ClubPromoReady {
  if (!prior || next.failed.length === 0) return next;
  const kept = { ...next };
  if (next.failed.includes('profile')) {
    kept.verifyPhone = prior.verifyPhone;
    kept.verifyEmail = prior.verifyEmail;
  }
  if (next.failed.includes('referral')) kept.referral = prior.referral;
  if (next.failed.includes('campaigns')) kept.campaigns = prior.campaigns;
  if (next.failed.includes('wheel')) {
    kept.welcomeSpin = prior.welcomeSpin;
    kept.bonusSpin = prior.bonusSpin;
  }
  return kept;
}

/** What this player can take right now, in the order the page lists it. */
export function readyOffers(ready: ClubPromoReady, native: boolean): ReadyOffer[] {
  const offers: ReadyOffer[] = [];
  if (ready.referral?.claim) offers.push('claim');
  if (ready.welcomeSpin) offers.push('welcome_spin');
  if (ready.bonusSpin) offers.push('bonus_spin');
  if (ready.verifyPhone && !native) offers.push('verify_phone');
  if (ready.verifyEmail && !native) offers.push('verify_email');
  return offers;
}

/** The number on the lobby button and beside Ready For You. Verifying an email finishes a signup; it is not a reward. */
export function readyRewardCount(ready: ClubPromoReady, native: boolean): number {
  return (
    readyOffers(ready, native).filter((offer) => offer !== 'verify_email').length +
    ready.campaigns.filter(campaignIsReady).length
  );
}

/** How long the lobby may reuse an answer. The page always reads fresh. */
export const READY_MAX_AGE_MS = 120_000;

interface Held {
  at: number;
  pending: Promise<ClubPromoReady>;
}
const held = new Map<string, Held>();
const known = new Map<string, ClubPromoReady>();

export function clearClubPromoReady(): void {
  held.clear();
  known.clear();
}

export function readClubPromoReady(
  clubId: string,
  userId: string,
  options: { fresh?: boolean } = {}
): Promise<ClubPromoReady> {
  const key = `${userId}:${clubId}`;
  const current = held.get(key);
  if (!options.fresh && current && Date.now() - current.at < READY_MAX_AGE_MS) {
    return current.pending;
  }
  const pending = (async () => {
    const { data, error } = await supabase.rpc('fn_club_promo_ready', { p_club_id: clubId });
    if (error) throw error;
    const answer = keepUnread(known.get(key), normaliseReady(data));
    known.set(key, answer);
    return answer;
  })();
  held.set(key, { at: Date.now(), pending });
  // A failed or partial read is not an answer to hold.
  const drop = () => {
    if (held.get(key)?.pending === pending) held.delete(key);
  };
  pending.then((answer) => answer.failed.length > 0 && drop(), drop);
  return pending;
}

/** Counts a tap for the owner's results. It never delays or breaks the tap.
 *  A tap can use a reward up, so the lobby asks again instead of reusing. */
export function recordOfferTap(clubId: string, offer: string): void {
  held.clear();
  void Promise.resolve(
    supabase.rpc('fn_club_promo_offer_tap', { p_club_id: clubId, p_offer: offer })
  ).catch(() => undefined);
}

/** Sends a count or a request without ever delaying or breaking the press it is about. */
function sendQuietly(door: string, args: Record<string, unknown>): void {
  try {
    void Promise.resolve(supabase.rpc(door, args)).catch(() => undefined);
  } catch {
    // The press has already done its work.
  }
}

/** The player opened one offer's card. */
export const recordCampaignOpened = (clubId: string, campaignId: string) =>
  sendQuietly('fn_club_promo_opened', { p_club_id: clubId, p_campaign_id: campaignId });

/** Text Now was pressed: the host sees who asked, whether or not the text is sent. */
export const recordDepositRequest = (clubId: string, campaignId: string) =>
  sendQuietly('fn_club_promo_deposit_request', { p_club_id: clubId, p_campaign_id: campaignId });

/** Who asked this host to deposit. `dismiss` puts one request away first. */
export async function readDepositRequests(
  clubId: string,
  dismiss?: string
): Promise<DepositRequests | null> {
  const { data, error } = await supabase.rpc('fn_club_promo_deposit_requests', {
    p_club_id: clubId,
    p_dismiss: dismiss ?? null,
  });
  if (error) throw error;
  return normaliseRequests(data);
}

export async function readPromoResults(clubId: string): Promise<PromoResult[] | null> {
  const { data, error } = await supabase.rpc('fn_club_promo_results', { p_club_id: clubId });
  if (error) throw error;
  return normaliseResults(data);
}

export async function readRecentPayouts(clubId: string): Promise<RecentPayout[]> {
  const { data, error } = await supabase.rpc('fn_club_promo_recent_payouts', { p_club_id: clubId });
  if (error) throw error;
  return normalisePayouts(data);
}

const WAITING: Partial<Record<ReferralFriend['state'], string>> = {
  waiting_phone: 'Waiting On Phone',
  waiting_email: 'Waiting On Email',
  waiting_app: 'Waiting For Them To Open Club Arena',
  waiting_join: 'Waiting For Them To Join The Club',
};
const REFUSED: Record<string, string> = {
  shared_phone: 'Not Counted. You Share A Phone Number.',
  shared_device: 'Not Counted. You Have Used The Same Device.',
  phone_already_used: 'Not Counted. This Phone Already Earned A Reward.',
  device_already_used: 'Not Counted. This Device Already Earned A Reward.',
  already_rewarded: 'Not Counted. This Player Already Earned A Reward.',
  existing_player: 'Not Counted. They Already Had An Account.',
  blocked: 'Not Counted. This Invite Was Blocked.',
  not_eligible: 'Not Counted. You Are Not An Active Player In This Club.',
  players_only: 'Not Counted. This Promo Is For Players Only.',
  another_inviter: 'Not Counted. Someone Else Invited Them First.',
};
const HELD: Record<string, string> = {
  paused: 'Verified. Rewards Are Paused Right Now.',
  wallet: 'Verified. Waiting For The Promo Wallet To Be Funded.',
  weekly_budget: "Verified. This Week's Rewards Are Used Up.",
  monthly_limit: 'Verified. You Reached Your Monthly Limit.',
  daily_limit: 'Verified. Paid Tomorrow, You Reached Your Daily Limit.',
  bankroll_challenge: 'Verified. Paid After Your Bankroll Challenge Ends.',
};

export function friendLine(friend: ReferralFriend, closed: string | null): string {
  if (friend.state === 'paid') return 'Paid';
  if (friend.state === 'earned') return (closed && HELD[closed]) || 'Verified. Ready To Claim.';
  return WAITING[friend.state] ?? REFUSED[friend.reason ?? ''] ?? 'Not Counted';
}

/** The offer on one line: what it pays, for what, and where the player stands. */
export function referLine(r: ReferralStatus): string {
  const n = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: 2 });
  return [
    `${n(r.amount)} Chips When They Join And Verify Phone And Email`,
    r.playThrough ? `Pay ${n(r.amount * r.playThrough)} In Fees To Cash Them Out` : null,
    r.closed === 'bankroll_challenge'
      ? 'Paid After Your Bankroll Challenge Ends'
      : r.closed === 'monthly_limit'
        ? 'Monthly Limit Reached, Paid Next Month'
        : r.closed === 'daily_limit'
          ? 'Daily Limit Reached, Paid Tomorrow'
          : 'Paid Automatically',
    `${n(r.paidThisMonth)} Of ${n(r.monthlyLimit)} This Month`,
  ]
    .filter(Boolean)
    .join(' · ');
}

export type ReferralSettingsDraft = {
  amount: string;
  weekly_budget: string;
  inviter_monthly_limit: string;
};

export function draftProblem(d: ReferralSettingsDraft): string | null {
  const amount = Number(d.amount);
  const budget = Number(d.weekly_budget);
  const limit = Number(d.inviter_monthly_limit);
  if (
    !d.amount.trim() ||
    !(amount >= 1 && amount <= 100) ||
    Math.round(amount * 100) / 100 !== amount
  )
    return 'Chips Per Friend Must Be From 1 To 100';
  if (!d.weekly_budget.trim() || !(budget >= 0 && budget <= 100000))
    return 'Weekly Budget Must Be From 0 To 100,000';
  if (!Number.isInteger(limit) || limit < 1 || limit > 500)
    return 'Monthly Limit Must Be From 1 To 500 Friends';
  return null;
}

const CLAIM_REFUSED: Record<string, string> = {
  frozen: 'Not Paid Yet. The Arena Is On A Short Break, So Try Again In A Few Minutes.',
  busy: 'Not Paid Yet. The Cashier Is Busy, So Try Again In A Moment.',
  weekly_budget: "Not Paid Yet. This Week's Rewards Are Used Up.",
  unavailable: 'Not Paid Yet. Please Try Again In A Moment.',
  bankroll_challenge: 'Not Paid Yet. It Is Paid After Your Bankroll Challenge Ends.',
  monthly_limit: 'Not Paid Yet. You Reached Your Monthly Limit.',
  wallet: 'Not Paid Yet. The Promo Wallet Needs To Be Funded.',
  paused: 'Not Paid Yet. Rewards Are Paused Right Now.',
};

/** What a claim answered. Only an unreadable answer is called unconfirmed. */
export function claimNotice(data: unknown): { paid: boolean; words: string } {
  const answer = isRecord(data) ? data : {};
  if (answer.paid === true) {
    const amount = Number(answer.amount);
    return {
      paid: true,
      words:
        answer.replayed === true
          ? 'Reward Already Paid'
          : `${amount > 0 ? `${amount.toLocaleString('en-US')} ` : ''}Chips Added To Your Club Wallet`,
    };
  }
  if (answer.paid === false)
    return {
      paid: false,
      words: CLAIM_REFUSED[String(answer.reason)] ?? 'Not Paid. See Your Invites Below.',
    };
  return { paid: false, words: 'Credit Unconfirmed. Check Your Wallet And Your Invites Below.' };
}
