import { cutFixed } from '../utils/format';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { KINGS_CLUB_UUID } from '../lib/constants';
import { useVisibilityRefresh } from '../hooks/useVisibilityRefresh';
import { withClubContext } from '../utils/clubScopedPath';
import { reportError } from '../utils/errorReporter';

type Settings = {
  enabled: boolean;
  rate: number;
  verified: number;
  revision: string;
  eligible: boolean;
};

export default function KingsWeeklyRakeback({ userId }: { userId: string }) {
  const [settings, setSettings] = useState<Settings>();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const mounted = useRef(false);

  const refresh = useCallback(
    async (change?: Settings) => {
      if (pending.current) return;
      pending.current = true;
      setBusy(true);
      setError(false);
      try {
        const { data, error: failure } = await supabase.rpc('fn_kings_weekly_rakeback', {
          p_account: userId,
          p_enabled: change ? !change.enabled : null,
          p_revision: change?.revision ?? null,
        });
        if (failure) throw failure;
        if (
          !data ||
          typeof data.eligible !== 'boolean' ||
          (data.eligible &&
            (typeof data.enabled !== 'boolean' ||
              !Number.isFinite(data.rate) ||
              !Number.isInteger(data.verified) ||
              typeof data.revision !== 'string'))
        ) {
          throw new Error('Invalid weekly rakeback response');
        }
        if (mounted.current) setSettings(data);
      } catch (cause) {
        reportError(cause, 'KingsWeeklyRakeback');
        if (mounted.current) setError(true);
      } finally {
        pending.current = false;
        if (mounted.current) setBusy(false);
      }
    },
    [userId]
  );

  useVisibilityRefresh(() => refresh());
  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => {
      mounted.current = false;
    };
  }, [refresh]);

  if (!error && settings?.eligible === false) return null;
  return (
    <section className="vip-panel rb-opt" aria-label="Weekly Rakeback" aria-busy={busy}>
      <h2>Weekly Rakeback</h2>
      {error ? (
        <div role="alert">
          We Couldn’t Confirm Your Setting.
          <button type="button" onClick={() => void refresh()}>
            Check Again
          </button>
        </div>
      ) : !settings ? (
        <p role="status">Checking Your Rate…</p>
      ) : (
        <>
          <button
            type="button"
            role="switch"
            aria-checked={settings.enabled}
            aria-label="Weekly Rakeback"
            disabled={busy}
            onClick={() => void refresh(settings)}
          >
            {busy ? 'Checking…' : settings.enabled ? 'On · Turn Off' : 'Off · Turn On'}
          </button>
          <p role="status">
            Current Rate: {Number(cutFixed(settings.rate * 100, 2))}% · {settings.verified} Verified{' '}
            {settings.verified === 1 ? 'Referral' : 'Referrals'}
          </p>
          <p>
            Turn On 10% Back On Future Play. Your First Verified Referral Raises It To 20%. Higher
            Agent Offers Still Apply.
          </p>
          <p>
            Earn 10 Chips Per Qualifying Friend Plus A 20% Share Of Their Eligible Rake, Before Any
            Split You Choose. New Eligible Friends Get 25 Promo Chips After Verifying Email And
            Phone.
          </p>
          <p>
            At 4 Verified Referrals, You Become An Agent Starting At 30% Commission. This Replaces
            Player Rakeback And Referral Rewards. Check Messenger To Choose A Time For A One-On-One.
          </p>
          <Link to={withClubContext('/promotions', KINGS_CLUB_UUID) + '&invite=1'}>
            Invite Friends
          </Link>
        </>
      )}
    </section>
  );
}
