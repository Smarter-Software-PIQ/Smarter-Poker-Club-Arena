import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { engineError } from '../../lib/promoCampaigns';
import { draftProblem, type ReferralSettingsDraft } from '../../lib/clubPromoReady';
import './ClubPromotions.css';

interface OwnerView {
  enabled: boolean;
  amount: number;
  weekly_budget: number;
  inviter_monthly_limit: number;
  wallet: number | null;
  paid_this_week: number;
  referrals_paid: number;
  chips_paid: number;
  offers: { offer: string; players: number; taps: number }[];
}

export const OFFER_NAMES: Record<string, string> = {
  page: 'Opened Club Promotions',
  claim: 'Claim Referral Reward',
  welcome_spin: 'Free Diamond Spin',
  bonus_spin: 'Free Bonus Spin',
  verify_phone: 'Verify Phone',
  verify_email: 'Verify Email',
  vip: 'VIP',
  refer: 'Refer A Friend',
  freeroll: 'Freerolls',
  trivia: 'Club Trivia',
  daily_bonus: 'Daily Check-In',
  challenges: 'Daily Challenges',
  bankroll_challenge: 'Bankroll Challenge',
  jackpot: 'Bad Beat Jackpot',
  rakeback: 'Weekly Rakeback',
  achievements: 'Achievements',
  leaderboards: 'Leaderboards',
  micro_task: 'Micro Tasks',
};
const chips = (n: number) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
const draftOf = (v: OwnerView): ReferralSettingsDraft => ({
  amount: String(v.amount),
  weekly_budget: String(v.weekly_budget),
  inviter_monthly_limit: String(v.inviter_monthly_limit),
});

/** The Midway Union owner's switch, amount and limits for the referral reward,
 *  with what the offers on this page earned. The server decides who sees it. */
export default function ReferralOwnerControls({
  round,
  onRead,
  onAllowed,
  onSaved,
}: {
  /** Moves with the page's own refresh, so Try Again re-reads this too. */
  round: number;
  onRead: (unread: boolean) => void;
  /** Whether the server showed this person the panel. */
  onAllowed?: (allowed: boolean) => void;
  onSaved: () => void;
}) {
  const [view, setView] = useState<OwnerView | null>(null);
  const [draft, setDraft] = useState<ReferralSettingsDraft | null>(null);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const live = useRef(true);
  const call = useCallback(async (changes: Record<string, unknown> | null) => {
    const { data, error } = await supabase.rpc('fn_ca_promo_referral_owner', {
      p_changes: changes,
    });
    if (error) throw error;
    return data?.allowed === true ? (data as OwnerView) : null;
  }, []);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  useEffect(() => {
    let current = true;
    call(null).then(
      (answer) => {
        if (!current) return;
        onRead(false);
        onAllowed?.(answer !== null);
        if (!answer) return;
        setView(answer);
        // What the owner is typing is theirs until they save it.
        setDraft((typed) => typed ?? draftOf(answer));
      },
      () => current && onRead(true)
    );
    return () => {
      current = false;
    };
  }, [call, onAllowed, onRead, round]);
  if (!view || !draft) return null;

  async function save(changes: Record<string, unknown>, done: string) {
    if (saving) return;
    setSaving(true);
    setNote('Saving');
    try {
      const answer = await call(changes);
      if (!answer) throw new Error('Refused');
      if (!live.current) return;
      setView(answer);
      if ('amount' in changes) setDraft(draftOf(answer));
      setNote(done);
      onSaved();
    } catch (error) {
      if (live.current) setNote(engineError(error));
    } finally {
      if (live.current) setSaving(false);
    }
  }
  const field = (key: keyof ReferralSettingsDraft, label: string) => (
    <label>
      {label}
      <input
        inputMode="decimal"
        value={draft[key]}
        onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
      />
    </label>
  );
  return (
    <section className="arena-case arena-ops-case club-offers-owner" aria-label="Referral Controls">
      <h2 className="arena-section-title">
        Referral Controls <small>Owner Only</small>
      </h2>
      <dl>
        <div className="arena-meter">
          <dt>Paid This Week</dt>
          <dd>{chips(view.paid_this_week)}</dd>
        </div>
        <div className="arena-meter">
          <dt>Friends Rewarded</dt>
          <dd>{chips(view.referrals_paid)}</dd>
        </div>
        <div className="arena-meter">
          <dt>Promo Wallet</dt>
          <dd>{view.wallet === null ? '-' : chips(Math.floor(view.wallet))}</dd>
        </div>
      </dl>
      <div className="arena-switch" role="group" aria-label="Referral Reward">
        {[true, false].map((on) => (
          <button
            key={String(on)}
            type="button"
            aria-pressed={view.enabled === on}
            disabled={saving}
            onClick={() =>
              view.enabled !== on &&
              void save({ enabled: on }, on ? 'Referral Reward Is On' : 'Referral Reward Is Paused')
            }
          >
            {on ? 'Reward On' : 'Paused'}
          </button>
        ))}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const problem = draftProblem(draft);
          if (problem) return setNote(problem);
          void save(
            {
              amount: Number(draft.amount),
              weekly_budget: Number(draft.weekly_budget),
              inviter_monthly_limit: Number(draft.inviter_monthly_limit),
            },
            'Referral Settings Saved'
          );
        }}
      >
        {field('amount', 'Chips Per Friend')}
        {field('weekly_budget', 'Weekly Budget')}
        {field('inviter_monthly_limit', 'Friends Per Player Each Month')}
        <div className="arena-switch">
          <button type="submit" className="club-offers-owner__save" disabled={saving}>
            Save Settings
          </button>
        </div>
      </form>
      {note && <p role="status">{note}</p>}
      <h3>Offer Results, Last 30 Days</h3>
      {view.offers.length === 0 ? (
        <p>No Taps Yet</p>
      ) : (
        <ul>
          {view.offers.map((o) => (
            <li key={o.offer}>
              <span>{OFFER_NAMES[o.offer] ?? 'Other'}</span>
              <span>
                {chips(o.players)} {o.players === 1 ? 'Player' : 'Players'}, {chips(o.taps)}{' '}
                {Number(o.taps) === 1 ? 'Tap' : 'Taps'}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
