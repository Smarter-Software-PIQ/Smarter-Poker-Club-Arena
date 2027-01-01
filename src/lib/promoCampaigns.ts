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

export type CampaignKind =
  | 'deposit_match'
  | 'deposit_reload'
  | 'chip_drop'
  | 'micro_task'
  | 'spotlight';
/** The first deposit bonus and the weekly reload: a text to the host, then a match. */
export const isDepositKind = (kind: CampaignKind) =>
  kind === 'deposit_match' || kind === 'deposit_reload';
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
/** Quiet is the server's: days since the player was last dealt a hand, anywhere. */
export const AUDIENCES = {
  all: 'Every Player',
  quiet_7: 'Players Who Have Not Played For 7 Days',
  quiet_14: 'Players Who Have Not Played For 14 Days',
} as const;
export type Audience = keyof typeof AUDIENCES;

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
  minDeposit: number;
  maxBonus: number;
  reward: number;
  taskUrl: string | null;
  taskSteps: string;
  opensAt: string | null;
  closesAt: string | null;
  playThrough: number;
  /** What fees winnings from these chips need on top, from the server's own rule. */
  winningsPlayThrough: number;
  state: CampaignState;
  reason: string | null;
  amount: number;
  readyAt: string | null;
  /** When a used-up weekly budget starts again. */
  resetsAt: string | null;
  /** The bonus needs a verified phone, and this player has not deposited yet. */
  needsPhone: boolean;
  /** The club owner's or agent's number a first deposit is texted to. */
  contactPhone: string | null;
}

type Raw = Record<string, unknown>;
const isRecord = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const KINDS: ReadonlySet<string> = new Set([
  'deposit_match',
  'deposit_reload',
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
      minDeposit: Number(c.min_deposit) || 0,
      maxBonus: Number(c.max_bonus) || 0,
      reward: Number(c.reward) || 0,
      taskUrl: text(c.task_url),
      taskSteps: text(c.task_steps) ?? '',
      opensAt: text(c.opens_at),
      closesAt: text(c.closes_at),
      playThrough: Number(c.play_through) || 0,
      winningsPlayThrough: Number(c.winnings_play_through) || 0,
      state: c.state as CampaignState,
      reason: text(c.reason),
      amount: Number(c.amount) || 0,
      readyAt: text(c.ready_at),
      resetsAt: text(c.resets_at),
      needsPhone: c.needs_phone === true,
      contactPhone: /^\+[1-9][0-9]{7,14}$/.test(String(c.contact_phone))
        ? String(c.contact_phone)
        : null,
    }));
}

export const promoChips = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });
const SIX_DAYS_MS = 6 * 86_400_000;
/** A weekday alone names the wrong week once the day is further off than that. */
const when = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString('en-US', {
        weekday: 'short',
        ...(Math.abs(Date.parse(iso) - Date.now()) > SIX_DAYS_MS
          ? { month: 'short', day: 'numeric' }
          : {}),
        hour: 'numeric',
        minute: '2-digit',
      })
    : 'Soon';

/** +17085551234 reads 708-555-1234; any other country keeps its full number. */
export const phoneWords = (e164: string) =>
  /^\+1\d{10}$/.test(e164) ? `${e164.slice(2, 5)}-${e164.slice(5, 8)}-${e164.slice(8)}` : e164;

/** Opens the player's own messages app with the request already written.
 *  The text names the player by Poker Alias, never by player number (Dan,
 *  2026-12-25: "IT SHOULD SEND THE 'POKER ALIAS' INSTEAD OF THE PLAYER NUMBER"). */
export function depositTextHref(c: PromoCampaign, pokerAlias?: string | null): string | null {
  if (c.state !== 'deposit' || !c.contactPhone) return null;
  const alias = pokerAlias?.trim();
  const who = alias ? ` My Poker Alias Is ${alias} On Smarter.Poker.` : '';
  const words = `Hi, I Would Like To Make ${
    c.kind === 'deposit_match' ? 'My First' : 'A'
  } Deposit And Get The ${promoChips(c.matchPercent)}% ${c.title}.${who}`;
  // Messages on iOS uses &body directly after the number. Android uses ?body.
  const apple =
    typeof navigator !== 'undefined' &&
    (/iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
  const separator = apple ? '&' : '?';
  return `sms:${c.contactPhone}${separator}body=${encodeURIComponent(words)}`;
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
  isDepositKind(c.kind) ? `${promoChips(c.matchPercent)}% ${c.title}` : c.title;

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
  fund: 'Not Available Right Now. Check Back Soon',
};
const refused = (reason: unknown, resetsAt: string | null) =>
  reason === 'budget' && resetsAt
    ? `This Week's Chips Are All Claimed. More ${when(resetsAt)}`
    : REFUSED[String(reason)];

/** Where this player stands, in one line. */
function standing(c: PromoCampaign): string | null {
  switch (c.state) {
    case 'soon':
      return `Opens ${when(c.opensAt)}`;
    case 'waiting':
      return `Your ${promoChips(c.amount)} Chips Are Ready To Claim ${when(c.readyAt)}`;
    case 'open':
      return isDepositKind(c.kind) ? `Your ${promoChips(c.amount)} Bonus Chips Are Ready` : null;
    case 'deposit':
      return (
        [
          c.needsPhone ? 'Verify Your Phone First So Your Bonus Can Be Paid' : null,
          c.contactPhone
            ? `Text ${phoneWords(c.contactPhone)} To Make ${
                c.kind === 'deposit_match' ? 'Your First' : 'A'
              } Deposit`
            : null,
        ]
          .filter(Boolean)
          .join(' · ') || null
      );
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
      return refused(c.reason, c.resetsAt) ?? 'Not Available';
    default:
      return null;
  }
}

/** What it pays and its terms, always from the campaign's own numbers. */
function terms(c: PromoCampaign): string | null {
  const through = c.playThrough
    ? `Cash Out After ${promoChips(c.playThrough)}x In Fees${
        c.winningsPlayThrough ? `, ${promoChips(c.winningsPlayThrough)}x On Winnings` : ''
      }`
    : null;
  const parts =
    c.kind === 'deposit_match'
      ? [
          `Up To ${promoChips(c.maxBonus)} Promo Chips`,
          'First Deposit Only',
          'Claim Before You Cash Out',
          through,
        ]
      : c.kind === 'deposit_reload'
        ? [
            `Up To ${promoChips(c.maxBonus)} Promo Chips`,
            'Your First Deposit Each Week',
            c.minDeposit > 1 ? `Deposit ${promoChips(c.minDeposit)} Or More` : null,
            'Recent Cash Outs Come Off Your Deposit',
            'Claim Within 7 Days, Before You Cash Out',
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
/** Whether a deposit bonus may hold the top of the page: one that can be taken,
 *  is being paid, or is the host's own to switch on. One this player can never
 *  or not now take (cashed out unplayed, phone already used, funds spent, this
 *  week's claimed) still says why, further down, and never as the top promo. */
export const campaignLeads = (c: PromoCampaign) =>
  isDepositKind(c.kind) &&
  (['deposit', 'verify_phone', 'open', 'waiting', 'pending'].includes(c.state) ||
    ['staff', 'setup', 'club_off', 'host_on'].includes(c.reason ?? ''));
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
    words:
      refused(answer.reason, text(answer.resets_at)) ??
      'This Promo Could Not Be Claimed. Please Try Again',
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
  min_deposit: string;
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
  audience: Audience;
  /** Percent of players never shown it, to measure what it changed. */
  holdout_percent: string;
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
  min_deposit: '1',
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
  audience: 'all',
  holdout_percent: '0',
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
  t('reload', 'Weekly Reload Bonus', false, {
    kind: 'deposit_reload',
    banner: 'prime-time-free-buy',
    icon: 'first-deposit',
    blurb: 'More Chips On A Deposit Every Week',
    cadence: 'weekly',
    match_percent: '10',
    min_deposit: '20',
    max_bonus: '100',
    weekly_budget: '1000',
  }),
  t('winback', 'We Miss You', false, {
    banner: 'welcome-back',
    icon: 'welcome-back',
    blurb: 'Chips To Come Back And Play With',
    reward: '10',
    audience: 'quiet_14',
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
  const held = number(d.holdout_percent);
  if (!(Number.isInteger(held) && held >= 0 && held <= 50))
    return 'Hold Out A Whole Percent From 0 To 50';
  if (isDepositKind(d.kind)) {
    const percent = number(d.match_percent);
    if (!(percent >= 1 && percent <= 100)) return 'Set The Bonus From 1 To 100 Percent';
    if (!money(d.min_deposit, 1, 100000)) return 'Set The Smallest Deposit, 1 To 100,000';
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
    audience: d.audience,
    holdout_percent: number(d.holdout_percent),
  };
  if (d.starts_at) out.starts_at = new Date(d.starts_at).toISOString();
  if (d.kind !== 'spotlight') out.weekly_budget = number(d.weekly_budget);
  if (isDepositKind(d.kind))
    return {
      ...out,
      cadence: d.kind === 'deposit_match' ? 'once' : 'weekly',
      match_percent: number(d.match_percent),
      min_deposit: number(d.min_deposit),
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
  audience?: Audience;
  holdout_percent?: number;
  /** This week's spending. used_up: players see the offer as gone until resets_at. */
  budget?: { spent: number; left: number; used_up: boolean; resets_at: string } | null;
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
    min_deposit: str(c.min_deposit ?? 1),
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
    audience: String(c.audience) in AUDIENCES ? (c.audience as Audience) : 'all',
    holdout_percent: str(c.holdout_percent ?? 0),
  };
}

/* ── WHO ASKED, WHAT IT DID, WHAT IT PAID ──────────────────────────────── */

export type DepositRequestStatus = 'waiting' | 'answered' | 'deposited' | 'claimed';
export interface DepositRequest {
  id: string;
  player: string;
  playerNumber: string | null;
  title: string;
  kind: 'deposit_match' | 'deposit_reload';
  askedAt: string;
  lastAskedAt: string;
  times: number;
  status: DepositRequestStatus;
}
export interface DepositRequests {
  /** 'club': sent to the club. 'agent': sent to this agent by their own players. */
  scope: 'club' | 'agent';
  waiting: number;
  requests: DepositRequest[];
}
const REQUEST_STATUS: Record<DepositRequestStatus, string> = {
  waiting: 'Waiting For You',
  answered: 'Contacted',
  deposited: 'Deposited',
  claimed: 'Bonus Claimed',
};
export const requestStatusWords = (r: DepositRequest) => REQUEST_STATUS[r.status];

/** Null when the caller hosts nobody here. */
export function normaliseRequests(raw: unknown): DepositRequests | null {
  if (!isRecord(raw) || raw.allowed !== true) return null;
  return {
    scope: raw.scope === 'agent' ? 'agent' : 'club',
    waiting: Number(raw.waiting) || 0,
    requests: (Array.isArray(raw.requests) ? raw.requests : [])
      .filter(isRecord)
      .filter(
        (r) =>
          text(r.id) &&
          text(r.asked_at) &&
          Object.prototype.hasOwnProperty.call(REQUEST_STATUS, String(r.status))
      )
      .map((r) => ({
        id: String(r.id),
        player: text(r.player) ?? 'Player',
        playerNumber: r.player_number == null ? null : String(r.player_number),
        title: text(r.title) ?? '',
        kind: r.kind === 'deposit_reload' ? 'deposit_reload' : 'deposit_match',
        askedAt: String(r.asked_at),
        lastAskedAt: text(r.last_asked_at) ?? String(r.asked_at),
        times: Number(r.times) || 1,
        status: r.status as DepositRequestStatus,
      })),
  };
}

export interface DepositorCount {
  players: number;
  depositors: number;
  firstDeposits: number;
  chipsDeposited: number;
}
export interface PromoResult {
  id: string;
  title: string;
  kind: CampaignKind;
  status: 'live' | 'paused' | 'ended';
  audience: Audience;
  holdoutPercent: number;
  opened: number;
  started: number;
  /** Players paid; `claims` counts every payment. */
  claimed: number;
  claims: number;
  chipsPaid: number;
  /** Players shown it, and what they deposited afterwards. */
  shown: DepositorCount;
  /** Players who would have been shown it, and what they deposited anyway. */
  heldOut: DepositorCount;
}
const count = (raw: Raw, players: unknown): DepositorCount => ({
  players: Number(players) || 0,
  depositors: Number(raw.depositors) || 0,
  firstDeposits: Number(raw.first_deposits) || 0,
  chipsDeposited: Number(raw.chips_deposited) || 0,
});

/** Null when the caller does not run this club's offers. */
export function normaliseResults(raw: unknown): PromoResult[] | null {
  if (!isRecord(raw) || raw.allowed !== true) return null;
  return (Array.isArray(raw.campaigns) ? raw.campaigns : [])
    .filter(isRecord)
    .filter((c) => text(c.id) && KINDS.has(String(c.kind)))
    .map((c) => {
      const held = isRecord(c.held_out) ? c.held_out : {};
      return {
        id: String(c.id),
        title: text(c.title) ?? '',
        kind: c.kind as CampaignKind,
        status: c.status === 'paused' || c.status === 'ended' ? c.status : 'live',
        audience: String(c.audience) in AUDIENCES ? (c.audience as Audience) : 'all',
        holdoutPercent: Number(c.holdout_percent) || 0,
        opened: Number(c.opened) || 0,
        started: Number(c.started) || 0,
        claimed: Number(c.claimed) || 0,
        claims: Number(c.claims) || 0,
        chipsPaid: Number(c.chips_paid) || 0,
        shown: count(c, c.shown),
        heldOut: count(held, held.players),
      };
    });
}

export interface RecentPayout {
  amount: number;
  title: string;
  paidAt: string;
}
export const normalisePayouts = (raw: unknown): RecentPayout[] =>
  (isRecord(raw) && Array.isArray(raw.payouts) ? raw.payouts : [])
    .filter(isRecord)
    .filter((p) => Number(p.amount) > 0 && text(p.title) && text(p.paid_at))
    .map((p) => ({ amount: Number(p.amount), title: String(p.title), paidAt: String(p.paid_at) }));

/** The server's own refusals are written for the operator; anything else is not shown raw. */
export function engineError(error: unknown): string {
  const e = isRecord(error) ? error : {};
  if (e.code === 'P0428') return 'Confirm Your Authenticator Code, Then Try Again';
  if (['22023', '42501', 'PPT03', 'PPT04'].includes(String(e.code)) && text(e.message))
    return String(e.message);
  return 'That Was Not Saved. Please Try Again';
}
