import { forwardRef, useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { engineError, mobileNumber, phoneWords, promoChips } from '../../lib/promoCampaigns';
import './ClubPromotions.css';

interface HostView {
  scope: 'club' | 'agent';
  title: string;
  match_percent: number;
  ceiling: number;
  enabled: boolean;
  phone: string | null;
  max_bonus: number | null;
  club_on: boolean;
}

/** THE HOST'S SWITCH (Dan, 2026-12-22). The first deposit bonus stays hidden in
 *  a club until its owner turns it on and links a mobile number, and hidden
 *  from an agent's players until that agent does the same. A player's press on
 *  the card offers Messenger and a separate SMS draft. The server decides who sees
 *  this panel and refuses a switch with no number behind it. */
const PromoDepositSetup = forwardRef<
  HTMLElement,
  {
    clubId: string;
    round: number;
    onRead: (unread: boolean) => void;
    /** Whether the server showed this person the panel. */
    onAllowed?: (allowed: boolean) => void;
    onSaved: () => void;
  }
>(function PromoDepositSetup({ clubId, round, onRead, onAllowed, onSaved }, ref) {
  const [view, setView] = useState<HostView | null>(null);
  const [phone, setPhone] = useState<string | null>(null);
  const [most, setMost] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const live = useRef(true);
  const call = useCallback(
    async (payload: Record<string, unknown> | null) => {
      const { data, error } = await supabase.rpc('fn_club_promo_deposit_host', {
        p_club_id: clubId,
        p_payload: payload,
      });
      if (error) throw error;
      return data?.allowed === true && data.title ? (data as HostView) : null;
    },
    [clubId]
  );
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
        setView(answer);
      },
      () => current && onRead(true)
    );
    return () => {
      current = false;
    };
  }, [call, onAllowed, onRead, round]);
  if (!view) return null;

  // What the host is typing is theirs until they save it.
  const typedPhone = phone ?? (view.phone ? phoneWords(view.phone) : '');
  const typedMost = most ?? String(view.max_bonus ?? view.ceiling);
  const players = view.scope === 'club' ? 'Your Players' : 'Your Downline';

  async function save(enabled: boolean) {
    if (saving || !view) return;
    const number = mobileNumber(typedPhone);
    const award = Number(typedMost);
    if (enabled && !number) return setNote('Enter Your Mobile Number With Its Area Code First');
    if (!(award >= 1 && award <= view.ceiling))
      return setNote(`Set The Most Bonus From 1 To ${promoChips(view.ceiling)} Chips`);
    if (Math.round(award * 100) !== Number((award * 100).toFixed(6)))
      return setNote('Use No More Than Two Decimals For The Most Bonus');
    setSaving(true);
    setNote('Saving');
    try {
      const answer = await call({ enabled, phone: number, max_bonus: award });
      if (!answer) throw new Error('Refused');
      if (!live.current) return;
      setView(answer);
      setPhone(null);
      setMost(null);
      setNote(
        answer.enabled
          ? view.scope === 'agent' && !answer.club_on
            ? 'Saved. It Shows To Your Downline As Soon As Your Club Owner Turns It On'
            : `The Bonus Is On. ${players} Can Request It In Messenger Or Text You`
          : 'The Bonus Is Off And Hidden'
      );
      onSaved();
    } catch (error) {
      if (live.current) setNote(engineError(error));
    } finally {
      if (live.current) setSaving(false);
    }
  }

  return (
    <section
      ref={ref}
      className="arena-case arena-ops-case club-offers-owner promo-deposit-setup"
      aria-label="First Deposit Bonus Switch"
    >
      <h2 className="arena-section-title">
        {promoChips(view.match_percent)}% {view.title}{' '}
        <small>{view.scope === 'club' ? 'Owner Only' : 'Agent Only'}</small>
      </h2>
      <p>
        {view.enabled
          ? `On. ${players} Can Request This Bonus In Messenger Or Text ${view.phone ? phoneWords(view.phone) : 'You'} To Deposit.`
          : `Off. ${players} Do Not See This Bonus Until You Turn It On And Link Your Mobile Number.`}
        {view.scope === 'agent' && !view.club_on
          ? ' Your Club Owner Has Not Turned It On For This Club Yet.'
          : ''}
      </p>
      <label>
        Your Mobile Number
        <input
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          placeholder="708-555-0100"
          value={typedPhone}
          onChange={(e) => setPhone(e.target.value)}
        />
      </label>
      <label>
        Most Bonus For One Player
        <input inputMode="decimal" value={typedMost} onChange={(e) => setMost(e.target.value)} />
      </label>
      <div className="arena-switch" role="group" aria-label="First Deposit Bonus">
        <button
          type="button"
          aria-pressed={view.enabled}
          disabled={saving}
          onClick={() => void save(true)}
        >
          {view.enabled ? 'Save And Keep On' : 'Turn On'}
        </button>
        <button
          type="button"
          aria-pressed={!view.enabled}
          disabled={saving || !view.enabled}
          onClick={() => void save(false)}
        >
          {view.enabled ? 'Turn Off' : 'Off'}
        </button>
      </div>
      {note && <p role="status">{note}</p>}
    </section>
  );
});
export default PromoDepositSetup;
