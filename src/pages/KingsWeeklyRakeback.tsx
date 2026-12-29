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
    <section className="vip-panel rb-opt" aria-label="Weekly rakeback" aria-busy={busy}>
      <h2>Weekly Rakeback</h2>
      {error ? (
        <div role="alert">
          We couldn’t confirm your setting.
          <button type="button" onClick={() => void refresh()}>
            Check Again
          </button>
        </div>
      ) : !settings ? (
        <p role="status">Checking your rate…</p>
      ) : (
        <>
          <button
            type="button"
            role="switch"
            aria-checked={settings.enabled}
            aria-label="Weekly rakeback"
            disabled={busy}
            onClick={() => void refresh(settings)}
          >
            {busy ? 'Checking…' : settings.enabled ? 'On · Turn Off' : 'Off · Turn On'}
          </button>
          <p role="status">
            Current rate: {Number((settings.rate * 100).toFixed(2))}% · {settings.verified} verified{' '}
            {settings.verified === 1 ? 'referral' : 'referrals'}
          </p>
          <p>
            Turn on 10% back on future play. Your first verified referral raises it to 20%. Higher
            agent offers still apply.
          </p>
          <p>
            Earn 10 chips per qualifying friend plus a 20% share of their eligible rake, before any
            split you choose. New eligible friends get 25 promo chips after verifying email and
            phone.
          </p>
          <p>
            At 4 verified referrals, you become an agent starting at 30% commission. This replaces
            player rakeback and referral rewards. Check Messenger to choose a time for a one-on-one.
          </p>
          <Link to={withClubContext('/promotions', KINGS_CLUB_UUID) + '&invite=1'}>
            Invite Friends
          </Link>
        </>
      )}
    </section>
  );
}
