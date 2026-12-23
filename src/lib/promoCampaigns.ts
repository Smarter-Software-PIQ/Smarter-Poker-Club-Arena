/**
 * THE PROMO ENGINE'S WORDS AND TEMPLATES (Dan, 2026-12-22).
 *
 * The server decides what an offer is, who may take it and what it pays
 * (smarter_private.promo_campaign_verdict). This file only turns that answer
 * into words, and an operator's choices into a promo the server will check.
 * Every number a player reads comes from the campaign itself, so the words can
 * never promise something the payment does not make.
 */
import { PROMO_BANNERS, PROMO_ICONS, type PromoBanner, type PromoIcon } from './promoArt';

export type CampaignKind = 'deposit_match' | 'chip_drop' | 'micro_task' | 'spotlight';
export type CampaignState =
  | 'open'
  | 'info'
  | 'soon'
  | 'deposit'
  | 'waiting'
  | 'verify_phone'
  | 'pending'
  | 'claimed'
  | 'gone'
  | 'blocked';
export type Cadence = 'once' | 'daily' | 'weekly';

export const DESTINATIONS = {
  tournaments: 'Tournaments',
  cash: 'Cash Games',
  wheel: 'Diamond Games',
  bonuses: 'Daily Bonus',
  challenges: 'Daily Challenges',
  leaderboard: 'Leaderboards',
  rakeback: 'Weekly Rakeback',
  jackpot: 'Bad Beat Jackpot',
  cashier: 'Cashier',
} as const;
export type Destination = keyof typeof DESTINATIONS;

/** Where a spotlight, or Deposit Now, takes the player. */
export function campaignPath(destination: Destination, clubId: string): string {
  const club = `/clubs/${clubId}`;
  switch (destination) {
    case 'cash':
      return club;
    case 'jackpot':
      return `${club}?bbj=1`;
    case 'tournaments':
    case 'wheel':
    case 'cashier':
      return `${club}/${destination}`;
    default:
      return `/${destination}?club=${encodeURIComponent(clubId)}`;
  }
}

export interface PromoCampaign {
  id: string;
  kind: CampaignKind;
  title: string;
  blurb: string;
  banner: PromoBanner;
  icon: PromoIcon;
  destination: Destination | null;
  cadence: Cadence;
  matchPercent: number;
  maxBonus: number;
  reward: number;
  taskUrl: string | null;
  taskSteps: string;
  opensAt: string | null;
  closesAt: string | null;
  playThrough: number;
  state: CampaignState;
  reason: string | null;
  amount: number;
  readyAt: string | null;
  /** The club owner's or agent's number a first deposit is texted to. */
  contactPhone: string | null;
}

type Raw = Record<string, unknown>;
const isRecord = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const KINDS: ReadonlySet<string> = new Set([
  'deposit_match',
  'chip_drop',
  'micro_task',
  'spotlight',
]);
const STATES: ReadonlySet<string> = new Set([
  'open',
  'info',
  'soon',
  'deposit',
  'waiting',
  'verify_phone',
  'pending',
  'claimed',
  'gone',
  'blocked',
]);
export const bannerOr = (v: unknown): PromoBanner =>
  (PROMO_BANNERS as readonly unknown[]).includes(v) ? (v as PromoBanner) : 'fallback';
export const iconOr = (v: unknown): PromoIcon =>
  (PROMO_ICONS as readonly unknown[]).includes(v) ? (v as PromoIcon) : 'claim-reward';

/** A row this build does not understand is left out, never drawn half right. */
export function normaliseCampaigns(raw: unknown): PromoCampaign[] {
  return (Array.isArray(raw) ? raw : [])
    .filter(isRecord)
    .filter(
      (c) => text(c.id) && text(c.title) && KINDS.has(String(c.kind)) && STATES.has(String(c.state))
    )
    .filter((c) => c.kind !== 'micro_task' || /^https:\/\//.test(String(c.task_url)))
    .map((c) => ({
      id: String(c.id),
      kind: c.kind as CampaignKind,
      title: String(c.title),
      blurb: text(c.blurb) ?? '',
      banner: bannerOr(c.banner),
      icon: iconOr(c.icon),
      destination: String(c.destination) in DESTINATIONS ? (c.destination as Destination) : null,
      cadence: c.cadence === 'daily' || c.cadence === 'weekly' ? c.cadence : 'once',
      matchPercent: Number(c.match_percent) || 0,
      maxBonus: Number(c.max_bonus) || 0,
      reward: Number(c.reward) || 0,
      taskUrl: text(c.task_url),
      taskSteps: text(c.task_steps) ?? '',
      opensAt: text(c.opens_at),
      closesAt: text(c.closes_at),
      playThrough: Number(c.play_through) || 0,
      state: c.state as CampaignState,
      reason: text(c.reason),
      amount: Number(c.amount) || 0,
      readyAt: text(c.ready_at),
      contactPhone: /^\+[1-9][0-9]{7,14}$/.test(String(c.contact_phone))
        ? String(c.contact_phone)
        : null,
    }));
}

export const promoChips = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });
const when = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString('en-US', {
        weekday: 'short',
        hour: 'numeric',
        minute: '2-digit',
      })
    : 'Soon';

/** +17085551234 reads 708-555-1234; any other country keeps its full number. */
export const phoneWords = (e164: string) =>
  /^\+1\d{10}$/.test(e164) ? `${e164.slice(2, 5)}-${e164.slice(5, 8)}-${e164.slice(8)}` : e164;

/** Opens the player's own messages app with the request already written. */
export function depositTextHref(c: PromoCampaign, playerNumber?: string | null): string | null {
  if (c.state !== 'deposit' || !c.contactPhone) return null;
  const who = playerNumber ? ` I Am Player ${playerNumber} On Smarter.Poker.` : '';
  const words = `Hi, I Would Like To Make My First Deposit And Get The ${promoChips(c.matchPercent)}% ${c.title}.${who}`;
  return `sms:${c.contactPhone}?&body=${encodeURIComponent(words)}`;
}

/** What a host may type for their number, as the server will store it. */
export function mobileNumber(typed: string): string | null {
  const digits = typed.replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return typed.trim().startsWith('+') && digits.length >= 8 && digits.length <= 15
    ? `+${digits}`
    : null;
}

/** Every part of an offer, one to a line, for the card when it is opened. */
export const campaignDetails = (c: PromoCampaign): string[] =>
  campaignLine(c).split(' · ').filter(Boolean);

export const campaignName = (c: PromoCampaign) =>
  c.kind === 'deposit_match' ? `${promoChips(c.matchPercent)}% ${c.title}` : c.title;

const REFUSED: Record<string, string> = {
  staff: 'Owner Preview. Players Claim This',
  setup: 'Off. Turn It On And Link Your Mobile Number So Your Players See It',
  club_off: 'Your Club Owner Has Not Turned This On Yet',
  host_on: 'On For Your Players. They Text You To Deposit',
  returned: 'This Deposit Was Returned Or Cashed Out, So There Is No Bonus On It',
  phone_used: 'This Phone Number Already Claimed It',
  device_used: 'This Device Already Claimed It',
  review: 'Your Account Is Under Review. Contact Support',
  bankroll_challenge: 'Available When Your Bankroll Challenge Ends',
  all_claimed: 'All Claimed',
  budget: "This Week's Chips Are All Claimed. More Next Week",
};

/** Where this player stands, in one line. */
function standing(c: PromoCampaign): string | null {
  switch (c.state) {
    case 'soon':
      return `Opens ${when(c.opensAt)}`;
    case 'waiting':
      return `Your ${promoChips(c.amount)} Chips Unlock ${when(c.readyAt)}`;
    case 'open':
      return c.kind === 'deposit_match'
        ? `Your ${promoChips(c.amount)} Bonus Chips Are Ready`
        : null;
    case 'deposit':
      return c.contactPhone
        ? `Text ${phoneWords(c.contactPhone)} To Make Your First Deposit`
        : null;
    case 'verify_phone':
      return 'Verify Your Phone To Claim It';
    case 'pending':
      return 'Sent. The Club Is Checking Your Task';
    case 'claimed':
      return c.cadence === 'daily'
        ? 'Claimed. Back Tomorrow'
        : c.cadence === 'weekly'
          ? 'Claimed. Back Next Week'
          : 'Claimed';
    case 'gone':
    case 'blocked':
      return REFUSED[c.reason ?? ''] ?? 'Not Available';
    default:
      return null;
  }
}

/** What it pays and its terms, always from the campaign's own numbers. */
function terms(c: PromoCampaign): string | null {
  const through = c.playThrough ? `${promoChips(c.playThrough)}x Play Through` : null;
  const parts =
    c.kind === 'deposit_match'
      ? [
          `Up To ${promoChips(c.maxBonus)} Promo Chips`,
          'First Deposit Only',
          'Claim Before You Cash Out',
          through,
        ]
      : c.kind === 'spotlight'
        ? []
        : [
            `${promoChips(c.reward)} Promo Chips`,
            c.cadence === 'daily' ? 'Every Day' : c.cadence === 'weekly' ? 'Every Week' : null,
            c.state === 'open' && c.closesAt ? `Until ${when(c.closesAt)}` : null,
            through,
          ];
  return parts.filter(Boolean).join(' · ') || null;
}

export const campaignLine = (c: PromoCampaign) =>
  [standing(c), c.blurb || null, terms(c)].filter(Boolean).join(' · ');

export function campaignAction(c: PromoCampaign): string {
  switch (c.state) {
    case 'open':
      return c.kind === 'micro_task' ? 'Start' : `Claim ${promoChips(c.amount)}`;
    case 'deposit':
      return c.contactPhone ? 'Text Now' : 'Deposit Now';
    case 'verify_phone':
      return 'Verify';
    case 'info':
      return 'Open';
    case 'soon':
      return 'Soon';
    case 'waiting':
    case 'pending':
      return 'Pending';
    case 'claimed':
      return 'Claimed';
    default:
      return c.reason === 'setup'
        ? 'Turn On'
        : c.reason === 'staff' || c.reason === 'host_on'
          ? 'Preview'
          : c.reason === 'club_off'
            ? 'Waiting'
            : 'Closed';
  }
}

/** Nothing to press yet, but still on offer: shown bright, never greyed out. */
export const campaignIsAhead = (c: PromoCampaign) =>
  c.state === 'soon' ||
  c.state === 'waiting' ||
  c.state === 'pending' ||
  ['staff', 'setup', 'club_off', 'host_on'].includes(c.reason ?? '');
export const campaignIsReady = (c: PromoCampaign) => c.kind !== 'micro_task' && c.state === 'open';
/** A one-time offer already taken has nothing left to say. */
export const campaignShows = (c: PromoCampaign) => !(c.state === 'claimed' && c.cadence === 'once');

export function claimWords(raw: unknown): { paid: boolean; words: string } {
  const answer = isRecord(raw) ? raw : {};
  const amount = promoChips(Number(answer.amount) || 0);
  if (answer.paid === true)
    return { paid: true, words: `${amount} Promo Chips Are In Your Wallet` };
  if (answer.state === 'pending')
    return { paid: false, words: 'Sent. Your Chips Arrive When The Club Approves It' };
  if (answer.state === 'claimed') return { paid: false, words: 'You Already Claimed This' };
  if (answer.reason === 'busy')
    return { paid: false, words: 'The Cashier Is Busy. Please Try Again' };
  if (answer.reason === 'frozen')
    return { paid: false, words: 'Payments Are Paused For A Moment. Please Try Again Shortly' };
  if (answer.reason === 'proof_needed')
    return { paid: false, words: 'Tell The Club What You Did First' };
  return {
    paid: false,
    words: REFUSED[String(answer.reason)] ?? 'This Promo Could Not Be Claimed. Please Try Again',
  };
}

/* ── THE GENERATOR ─────────────────────────────────────────────────────── */

export interface PromoDraft {
  id?: string;
  fund: 'union' | 'club';
  kind: CampaignKind;
  title: string;
  blurb: string;
  banner: PromoBanner;
  icon: PromoIcon;
  destination: Destination;
  match_percent: string;
  max_bonus: string;
  reward: string;
  weekly_budget: string;
  cadence: Cadence;
  max_claims: string;
  weekdays: number[];
  from: string;
  to: string;
  task_url: string;
  task_steps: string;
  starts_at: string;
  ends_at: string;
}

const BLANK: PromoDraft = {
  fund: 'club',
  kind: 'chip_drop',
  title: '',
  blurb: '',
  banner: 'fallback',
  icon: 'claim-reward',
  destination: 'tournaments',
  match_percent: '25',
  max_bonus: '250',
  reward: '5',
  weekly_budget: '250',
  cadence: 'once',
  max_claims: '',
  weekdays: [],
  from: '',
  to: '',
  task_url: '',
  task_steps: '',
  starts_at: '',
  ends_at: '',
};

/** Pick one and every field, picture included, is already filled in. `auto`
 *  marks the week that Auto Build makes. */
export const PROMO_TEMPLATES: { key: string; label: string; auto: boolean; draft: PromoDraft }[] = [
  t('midnight', 'Midnight Drop', true, {
    banner: 'midnight-free-buy',
    blurb: 'Free Chips For The Late Crew',
    cadence: 'daily',
    from: '23:00',
    to: '00:00',
    max_claims: '25',
    weekly_budget: '500',
  }),
  t('morning', 'Morning Drop', false, {
    banner: 'morning-free-buy',
    blurb: 'Start The Day With Free Chips',
    cadence: 'daily',
    from: '08:00',
    to: '10:00',
    max_claims: '25',
    weekly_budget: '500',
  }),
  t('weekend', 'Weekend Prime Time Drop', true, {
    banner: 'prime-time-free-buy',
    blurb: 'Free Chips Before The Big Games',
    cadence: 'daily',
    weekdays: [5, 6],
    from: '19:00',
    to: '22:00',
    reward: '10',
    max_claims: '25',
    weekly_budget: '500',
  }),
  t('wednesday', 'Welcome Back Wednesday', true, {
    banner: 'welcome-back',
    icon: 'welcome-back',
    blurb: 'We Saved You Some Chips',
    cadence: 'weekly',
    weekdays: [3],
  }),
  t('deposit', 'First Deposit Bonus', false, {
    kind: 'deposit_match',
    banner: 'first-deposit',
    icon: 'first-deposit',
    blurb: 'More Chips On Your First Deposit',
    weekly_budget: '2500',
  }),
  t('task', 'Micro Task', false, {
    kind: 'micro_task',
    title: '',
    banner: 'free-buy-tickets',
    task_steps: 'Open The Site, Finish The Sign Up, Then Send Us Your Username There.',
  }),
  t('jackpot', 'Jackpot Monday', true, {
    kind: 'spotlight',
    banner: 'bad-beat-jackpot',
    icon: 'bad-beat-jackpot',
    destination: 'jackpot',
    blurb: 'See What A Bad Beat Pays Tonight',
    weekdays: [1],
  }),
  t('freebuys', 'Free Buy Sunday', true, {
    kind: 'spotlight',
    banner: 'free-buy-tickets',
    icon: 'free-buy-ticket',
    destination: 'tournaments',
    blurb: 'A Full Day Of Free Buy Tournaments',
    weekdays: [0],
  }),
  t('rakeback', 'Rakeback Tuesday', true, {
    kind: 'spotlight',
    banner: 'weekly-rakeback',
    icon: 'rakeback',
    destination: 'rakeback',
    blurb: 'Check What Your Play Earned',
    weekdays: [2],
  }),
];
function t(key: string, title: string, auto: boolean, draft: Partial<PromoDraft>) {
  return { key, label: title, auto, draft: { ...BLANK, title, ...draft } };
}

/** The week Auto Build makes: every auto template this club does not already have. */
export function autoWeek(fund: PromoDraft['fund'], titles: string[]): PromoDraft[] {
  const have = new Set(titles.map((x) => x.trim().toLowerCase()));
  return PROMO_TEMPLATES.filter((x) => x.auto && !have.has(x.draft.title.toLowerCase())).map(
    (x) => ({ ...x.draft, fund })
  );
}

const minutes = (hhmm: string): number | null => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  if (!m) return null;
  const total = Number(m[1]) * 60 + Number(m[2]);
  return Number(m[2]) < 60 && total <= 1440 ? total : null;
};
/** A time box cannot hold 24:00, so an end of midnight is read as day's end. */
const endMinutes = (hhmm: string) => (hhmm === '00:00' ? 1440 : minutes(hhmm));
const number = (v: string) => (v.trim() === '' ? NaN : Number(v));
const cents = (n: number) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6;

/** The first thing wrong with a draft, in words, or null. The server checks again. */
export function promoProblem(d: PromoDraft): string | null {
  if (d.title.trim().length < 3 || d.title.trim().length > 48)
    return 'Give It A Name Of 3 To 48 Letters';
  if (d.blurb.length > 160) return 'Keep The Line Under 160 Letters';
  const money = (v: string, low: number, high: number) => {
    const n = number(v);
    return n >= low && n <= high && cents(n);
  };
  if (d.kind !== 'spotlight' && !money(d.weekly_budget, 1, 100000))
    return 'Set A Weekly Budget From 1 To 100,000 Chips';
  if (d.kind === 'deposit_match') {
    const percent = number(d.match_percent);
    if (!(percent >= 1 && percent <= 100)) return 'Set The Bonus From 1 To 100 Percent';
    if (!money(d.max_bonus, 1, 10000)) return 'Set The Most One Player Can Get, 1 To 10,000';
    if (number(d.max_bonus) > number(d.weekly_budget))
      return 'The Weekly Budget Must Cover One Full Bonus';
    return null;
  }
  if (d.kind === 'chip_drop' || d.kind === 'micro_task') {
    if (!money(d.reward, 0.01, 1000)) return 'Set The Chips Each Player Gets, Up To 1,000';
    if (number(d.reward) > number(d.weekly_budget))
      return 'The Weekly Budget Must Cover One Reward';
    const limit = d.max_claims.trim();
    if (
      limit &&
      !(Number.isInteger(Number(limit)) && Number(limit) >= 1 && Number(limit) <= 100000)
    )
      return 'The Player Limit Must Be A Whole Number';
  }
  if (d.kind === 'micro_task') {
    if (
      !/^https:\/\/[A-Za-z0-9][A-Za-z0-9.-]*\.[A-Za-z]{2,}([/?#][^\s<>"]*)?$/.test(
        d.task_url.trim()
      )
    )
      return 'Paste The Full Link, Starting With https://';
    if (d.task_steps.trim().length < 3 || d.task_steps.trim().length > 400)
      return 'Tell Players What To Do, Up To 400 Letters';
  }
  if (d.from || d.to) {
    const from = minutes(d.from);
    const to = endMinutes(d.to);
    if (from === null || to === null || from >= to)
      return 'The End Time Must Be Later The Same Day';
  }
  if (d.starts_at && d.ends_at && new Date(d.ends_at) <= new Date(d.starts_at))
    return 'It Must End After It Starts';
  return null;
}

/** Only what this kind uses is sent, so a leftover field cannot refuse a save. */
export function promoPayload(d: PromoDraft): Record<string, unknown> {
  const out: Record<string, unknown> = {
    ...(d.id ? { id: d.id } : { fund: d.fund, kind: d.kind }),
    title: d.title.trim(),
    blurb: d.blurb.trim(),
    banner: d.banner,
    icon: d.icon,
  };
  if (d.starts_at) out.starts_at = new Date(d.starts_at).toISOString();
  if (d.kind !== 'spotlight') out.weekly_budget = number(d.weekly_budget);
  if (d.kind === 'deposit_match')
    return {
      ...out,
      match_percent: number(d.match_percent),
      min_deposit: 1,
      max_bonus: number(d.max_bonus),
    };
  if (d.ends_at) out.ends_at = new Date(d.ends_at).toISOString();
  out.weekdays = d.weekdays;
  if (d.from && d.to) {
    out.from_minute = minutes(d.from);
    out.to_minute = endMinutes(d.to);
  }
  if (d.kind === 'spotlight') return { ...out, destination: d.destination };
  out.reward = number(d.reward);
  out.cadence = d.cadence;
  if (d.max_claims.trim()) out.max_claims = Number(d.max_claims);
  if (d.kind === 'micro_task') {
    out.task_url = d.task_url.trim();
    out.task_steps = d.task_steps.trim();
  }
  return out;
}

export interface EngineCampaign {
  id: string;
  kind: CampaignKind;
  title: string;
  status: 'draft' | 'live' | 'paused' | 'ended';
  fund: 'union' | 'club';
  opens_at: string | null;
  can_pay: boolean;
  claims: number;
  chips_paid: number;
  paid_this_week: number;
  weekly_budget: number | null;
  [field: string]: unknown;
}
export interface EngineReview {
  id: string;
  title: string;
  amount: number;
  proof: string;
  player: string;
}
export interface EngineView {
  funds: { union?: number; club?: number };
  campaigns: EngineCampaign[];
  reviews: EngineReview[];
  saved: string[];
}

const local = (iso: unknown) => {
  if (typeof iso !== 'string') return '';
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};
const clock = (m: unknown) =>
  typeof m === 'number'
    ? `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
    : '';
const str = (v: unknown) => (v === null || v === undefined ? '' : String(v));

/** An existing promo back into the form. */
export function draftFrom(c: EngineCampaign): PromoDraft {
  return {
    id: c.id,
    fund: c.fund,
    kind: c.kind,
    title: c.title,
    blurb: str(c.blurb),
    banner: bannerOr(c.banner),
    icon: iconOr(c.icon),
    destination: (str(c.destination) in DESTINATIONS
      ? c.destination
      : 'tournaments') as Destination,
    match_percent: str(c.match_percent),
    max_bonus: str(c.max_bonus),
    reward: str(c.reward),
    weekly_budget: str(c.weekly_budget),
    cadence: c.cadence as Cadence,
    max_claims: str(c.max_claims),
    weekdays: Array.isArray(c.weekdays) ? c.weekdays.map(Number) : [],
    from: clock(c.from_minute),
    to: clock(c.to_minute),
    task_url: str(c.task_url),
    task_steps: str(c.task_steps),
    starts_at: local(c.starts_at),
    ends_at: local(c.ends_at),
  };
}

/** The server's own refusals are written for the operator; anything else is not shown raw. */
export function engineError(error: unknown): string {
  const e = isRecord(error) ? error : {};
  if (e.code === 'P0428') return 'Confirm Your Authenticator Code, Then Try Again';
  if (['22023', '42501', 'PPT03', 'PPT04'].includes(String(e.code)) && text(e.message))
    return String(e.message);
  return 'That Was Not Saved. Please Try Again';
}
