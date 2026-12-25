import { useEffect, useId, useState } from 'react';
import { useAuthUser } from '../../hooks/useAuthUser';
import { publicOrigin } from '../../lib/appBase';
import {
  readLowChipTexts,
  rememberAsked,
  saveLowChipTexts,
  wasAskedLately,
  type LowChipTexts,
} from '../../lib/lowChipTexts';
import '../console/SpadeConsole.css';
import './LowChipTextsChoice.css';

type Place = 'wallet' | 'popup';

/**
 * Permission to text a player who is low on chips: the same choice World Hub's
 * Notification Settings offers, in its exact words.
 *
 * - One choice, never checked for the player, saved only when they press Save.
 *   No other button on the screen records it.
 * - The full terms are on screen before Save can be pressed, and the version
 *   sent is the one that came with the words shown.
 * - Without a verified number there is no box, only the way to verify one.
 * - Nothing shows when the answer cannot be read.
 *
 * `wallet` always shows it, so it turns off exactly as it turns on. `popup` is
 * one small line under the out-of-chips keys: it holds its room from the start
 * so a late answer never moves those keys, it stays away once the answer is
 * yes, and once shown it does not come back for 30 days.
 */
export default function LowChipTextsChoice({ place }: { place: Place }) {
  const { user } = useAuthUser();
  return user?.id ? <Choice key={user.id} userId={user.id} place={place} /> : null;
}

function Choice({ userId, place }: { userId: string; place: Place }) {
  const inPopup = place === 'popup';
  const id = useId();
  const [askedLately] = useState(() => inPopup && wasAskedLately(userId));
  const [saved, setSaved] = useState<LowChipTexts | null>(null);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');

  useEffect(() => {
    if (askedLately) return;
    let live = true;
    void readLowChipTexts().then((answer) => {
      if (!live || !answer || (inPopup && answer.on)) return;
      setSaved(answer);
      setChecked(answer.on);
      if (inPopup) rememberAsked(userId);
    });
    return () => {
      live = false;
    };
  }, [askedLately, inPopup, userId]);

  if (askedLately) return null;
  if (!saved) return inPopup ? <div className="low-chip-texts low-chip-texts--bust" /> : null;

  const { wording, phoneVerified, phoneEnding } = saved;
  const save = async () => {
    setBusy(true);
    setNote('');
    try {
      const answer = await saveLowChipTexts(checked, wording.version);
      setSaved(answer);
      setChecked(answer.on);
      setNote(answer.on ? 'Saved. Texts Are On.' : 'Saved. Texts Are Off.');
    } catch (err) {
      setNote((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const next = encodeURIComponent(window.location.pathname + window.location.search);
  const canChoose = phoneVerified && !(inPopup && saved.on);
  const showTerms = !inPopup || (canChoose && checked);
  const status = (
    <span role="status" className="low-chip-texts__note">
      {note}
    </span>
  );

  const body = (
    <>
      {canChoose ? (
        <label className="low-chip-texts__choice">
          <input
            type="checkbox"
            className="sc-check__box"
            checked={checked}
            disabled={busy}
            aria-describedby={showTerms ? `${id}-terms` : undefined}
            onChange={(e) => {
              setChecked(e.target.checked);
              setNote('');
            }}
          />
          <span>{wording.label}</span>
        </label>
      ) : (
        !phoneVerified && (
          <p className="low-chip-texts__choice low-chip-texts__choice--verify">
            <span>
              {wording.label}:{' '}
              <a href={`${publicOrigin()}/hub/verify-phone?next=${next}`}>
                Verify Your Phone Number
              </a>{' '}
              To Turn This On.
            </span>
          </p>
        )
      )}
      {showTerms && (
        <>
          {canChoose && phoneEnding && (
            <p className="low-chip-texts__number">
              Texts Go To Your Verified Number Ending In {phoneEnding}.
            </p>
          )}
          <p id={`${id}-terms`} className="low-chip-texts__terms">
            {wording.terms}{' '}
            <a href={`${publicOrigin()}/terms`} target="_blank" rel="noopener noreferrer">
              Terms
            </a>{' '}
            And{' '}
            <a href={`${publicOrigin()}/privacy`} target="_blank" rel="noopener noreferrer">
              Privacy
            </a>
          </p>
        </>
      )}
      {canChoose && showTerms ? (
        <div className={`low-chip-texts__row${inPopup ? '' : ' arena-switch'}`}>
          <button
            type="button"
            className="low-chip-texts__key"
            disabled={busy || checked === saved.on}
            onClick={() => void save()}
          >
            {busy ? 'Saving' : 'Save My Choice'}
          </button>
          {status}
        </div>
      ) : (
        note && status
      )}
    </>
  );

  if (inPopup) {
    return (
      <div className={`low-chip-texts low-chip-texts--bust${showTerms ? ' is-open' : ''}`}>
        {body}
      </div>
    );
  }
  return (
    <section
      className="low-chip-texts low-chip-texts--wallet arena-case arena-ops-case"
      aria-labelledby={`${id}-title`}
    >
      <h3 id={`${id}-title`} className="arena-section-title">
        Low Chips Texts
      </h3>
      {body}
    </section>
  );
}
