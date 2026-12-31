import type { LegacyReceipt, LegacyTicket } from './LegacyRewardArchive';
import { APP_BASE_URL } from '../../lib/appBase';
import { supabase } from '../../lib/supabase';

export type Lane = 'arena' | 'missions';
export type Action =
  | 'step'
  | 'swap'
  | 'status'
  | 'shown'
  | 'claim'
  | 'answer'
  | 'equip'
  | 'save_note'
  | 'sync'
  | 'legacy';
export type Receipt = {
  date: string;
  day: number;
  items: string[];
  diamonds: number;
  fundingReason?: string | null;
};
export type Task = {
  index: number;
  title: string;
  prompt: string;
  options: string[];
  kind: 'choice' | 'note';
  completed: boolean;
  source?: string | null;
};
export type PracticeTask = {
  activity: 'practice' | 'replay' | 'lesson' | 'odds' | PersonalKind;
  index: number;
  goal: number;
  swapped: boolean;
  step: number;
  /** A personal mission's question, written by the server from the player's own records. */
  brief?: MissionBrief;
};
export type PersonalKind = 'hand' | 'stats' | 'club';
export type MissionBrief = {
  kind: PersonalKind;
  /** The hand or the tournament the question is about. */
  ref: string;
  at?: string;
  title?: string;
  /** How many recent hands the statistics cover. */
  hands?: number;
  table?: { position: string; hands: number; played: number; raised: number }[];
  /** Absent once every question is answered. */
  question?: string;
  options?: string[];
};
export type Pilot = {
  calendar?: { slot: number; streak: number; items: string[] };
  practice?: PracticeTask[];
  weeklyChests?: number;
  program: 'daily_v1';
  lane: Lane;
  date: string;
  resetAt: string;
  day: number;
  chapter: number;
  slot: number;
  eligible?: boolean;
  shownToday?: boolean;
  canShow?: boolean;
  claimed: boolean;
  receipt: Receipt | null;
  choices: string[];
  owned: string[];
  history: Receipt[];
  legacyHistory?: LegacyReceipt[];
  legacyTickets?: LegacyTicket[];
  recognition: string[];
  equipped?: {
    item: string;
    catalogSlot: string;
    equippedAt: string;
    expiresAt: string | null;
  }[];
  entitlements?: {
    item: string;
    earnedOn: string;
    activateBy: string | null;
    expiresAt: string | null;
    equippedAt: string | null;
  }[];
  notes?: Record<string, string>;
  tasks?: Task[];
  funded?: boolean;
  diamonds?: number;
  /** Null when the reward terms in force have no seven-date limit. */
  remaining7?: number | null;
  remaining30?: number;
  /** The amounts and limits in force for this member today, from smarter_private.daily_v1_reward_terms. */
  terms?: RewardTerms;
  /** Null while the reward terms in force have no streak protection. */
  protection?: StreakProtection | null;
};
export type StreakProtection = {
  /** What one shield costs, from the reward terms in force. */
  price: number;
  canBuy: boolean;
  reason:
    | 'vip_automatic'
    | 'already_protected'
    | 'protected_recently'
    | 'nothing_to_protect'
    | null;
  /** The missed date a purchase forgives at once. Null when the shield is bought ahead. */
  covers: string | null;
  availableOn: string | null;
  /** VIP and the free week: one missed date in any 7 is forgiven without a shield. */
  automatic: boolean;
  held: boolean;
  /** Yesterday, when today's check-in will forgive it. */
  willProtect: string | null;
  dates: { date: string; source: 'vip' | 'shield' }[];
  /** Missed dates we made good because World Hub had no claim button. Newest first. */
  covered?: string[];
};
export type RewardTerms = {
  version: number;
  vip: boolean;
  /** Day 1 To 7 Of The Weekly Check-In Streak For This Reward Date. */
  streakDay: number;
  ladder: number[];
  mission: number;
  dailyLimit: number;
  window7Limit: number | null;
  window30Limit: number;
  remainingToday: number;
  /** What This Lane Would Pay Now: The Amount In Force, Never More Than The Room Left. */
  offer: number;
  checkIn: {
    lane: string;
    diamonds: number;
    fundingReason: string | null;
  } | null;
};
export function diamondsCopy(count: number) {
  return count.toLocaleString('en-US') + (count === 1 ? ' Diamond' : ' Diamonds');
}
/** A reward date as players read it: December 22. */
export function dateCopy(date: string) {
  return new Date(date + 'T12:00:00Z').toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });
}
export type RewardProgram = Pilot | { program: 'legacy' };
export type Award = {
  id: string;
  label: string;
  art: string;
  desc: string;
  kind: string;
  group: string;
  firstDay: number;
};
export type Catalog = {
  index: Award[];
  arena: { name: string; ids: string[]; access: string }[];
};
export const assetRoot = APP_BASE_URL + 'rewards/daily-v2/';
let catalogPromise: Promise<Catalog> | undefined;
export function readCatalog(): Promise<Catalog> {
  if (!catalogPromise) {
    catalogPromise = fetch(assetRoot + 'catalog.json')
      .then(async (response) => {
        if (!response.ok) throw new Error('Reward Art Is Temporarily Unavailable');
        const catalog = (await response.json()) as Catalog;
        if (
          !Array.isArray(catalog.index) ||
          !Array.isArray(catalog.arena) ||
          catalog.arena.length !== 28
        ) {
          throw new Error('Reward Collection Could Not Be Loaded');
        }
        return catalog;
      })
      .catch((error) => {
        catalogPromise = undefined;
        throw error;
      });
  }
  return catalogPromise;
}
export async function rewardsRpc(
  member: string,
  lane: Lane,
  action: Action = 'status',
  args: {
    p_day?: string;
    p_item?: string;
    p_objective?: number;
    p_answer?: string;
  } = {}
): Promise<RewardProgram> {
  return readProgram(member, lane, 'sp_daily_rewards_v1', {
    p_lane: lane,
    p_action: action,
    ...args,
  });
}
/** Buys one streak shield. A repeat of the same request id is the same purchase. */
export async function protectStreak(
  member: string,
  lane: Lane,
  requestId: string
): Promise<RewardProgram> {
  return readProgram(member, lane, 'fn_protect_my_streak', {
    p_request_id: requestId,
    p_lane: lane,
  });
}
/** The server answered and refused, so nothing was bought and a new try is a new request. */
export class RewardRefusal extends Error {}
async function readProgram(
  member: string,
  lane: Lane,
  rpc: 'sp_daily_rewards_v1' | 'fn_protect_my_streak',
  params: Record<string, unknown>
): Promise<RewardProgram> {
  const {
    data: { session },
    error: sessionError,
  } = await supabase.auth.getSession();
  if (sessionError) throw sessionError;
  if (!session || session.user.id !== member) throw new Error('Sign In Again To See Your Rewards');
  const query = supabase.rpc(rpc, params);
  const { data, error } = await query.setHeader('Authorization', 'Bearer ' + session.access_token);
  if (error || !data || data.ok === false) {
    const messages: Record<string, string> = {
      progress_changed: 'Your Progress Changed. Refresh To Resume.',
      refresh_missions: 'Refresh To See Today’s Missions.',
      swap_unavailable: 'Choose An Unstarted Mission. One Swap Per Day.',
      reward_date_changed: 'The Reward Date Changed. Refresh To Continue.',
      incorrect_answer: 'That Answer Did Not Complete The Objective. Try Again.',
      observation_too_short: 'Write An Observation Of At Least Two Words And 12 Characters.',
      choice_changed: 'Your Available Reward Changed. Refresh To See The Current Offer.',
      item_unavailable: 'This Item Is No Longer Available To Equip.',
      insufficient_diamonds: 'You Do Not Have Enough Diamonds For A Streak Shield.',
      nothing_to_protect: 'There Is No Streak To Protect Yet. Check In First.',
      already_protected: 'Your Streak Is Already Protected.',
      protected_recently: 'One Missed Date Can Be Forgiven In Any 7 Dates.',
      vip_automatic: 'Your Streak Is Already Protected.',
      not_available: 'Streak Protection Is Not Available Right Now.',
      purchase_unavailable: 'The Shield Could Not Be Bought. No Diamonds Were Spent.',
      program_paused: 'Daily Rewards Are Paused. Please Try Again Later.',
      study_item_required: 'An Owned Study Item Is Required To Save This Note.',
      stale_day: 'The Reward Date Changed. Refresh Before Trying Again.',
    };
    // The player sees the friendly message; the report keeps the real cause
    // (a transport failure, a server refusal or an empty answer), so a read
    // the page cancelled by navigating away is recognised as exactly that.
    const failure = new (data?.error ? RewardRefusal : Error)(
      messages[String(data?.error)] ||
        (data?.error
          ? String(data.error).replace(/_/g, ' ')
          : 'Daily Rewards Are Temporarily Unavailable')
    );
    if (error) (failure as Error & { cause?: unknown }).cause = error;
    throw failure;
  }
  if (
    data.program !== 'legacy' &&
    (data.program !== 'daily_v1' ||
      data.lane !== lane ||
      !Number.isInteger(data.day) ||
      data.day < 1 ||
      !Array.isArray(data.choices))
  ) {
    throw new Error('Reward Status Could Not Be Verified');
  }
  return data;
}
export function titleCopy(text: string) {
  return text
    .replace(/_/g, ' ')
    .replace(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu, (word) =>
      word.replace(/^\p{Ll}/u, (c) => c.toUpperCase())
    );
}
