/**
 * The one-time line that says what a tournament star now does (owner,
 * 2026-12-31): "Star A Tournament To Be Reminded 3 Minutes Before It Starts".
 *
 * Shown above the lobby's game list until the player dismisses it. The
 * dismissal is the player's, not the device's: usePlayerPreference keeps it on
 * the account, the same memory the Add Note hint and the Lightning onboarding
 * use, so it stays dismissed on their other devices too.
 *
 * #SmarterDesign: a chrome ledger row (console-art/chrome-row) with a
 * chrome-stat key, the workspace's own art and inks. The bell is the chrome
 * bell already in public/images.
 */
import { usePlayerPreference } from '../../hooks/usePlayerPreference';
import { mediaUrl } from '../../utils/mediaBase';
import { STAR_REMINDER_ANNOUNCEMENT } from './starReminder';
import { STAR_REMINDER_BELL } from './starReminderArt';
import './StarReminderNotice.css';

export const STAR_REMINDER_NOTICE_PREFERENCE = 'lobby.starReminderNoticeDismissed';

export default function StarReminderNotice() {
  const [dismissed, setDismissed] = usePlayerPreference(
    STAR_REMINDER_NOTICE_PREFERENCE,
    false,
    'global'
  );
  if (dismissed) return null;
  return (
    <div className="lt-star-notice" role="note">
      <img
        className="lt-star-notice__bell"
        src={mediaUrl(STAR_REMINDER_BELL)}
        width={22}
        height={23}
        alt=""
      />
      <span className="lt-star-notice__text">{STAR_REMINDER_ANNOUNCEMENT}</span>
      <button
        type="button"
        className="lt-star-notice__dismiss"
        aria-label="Dismiss Reminder Tip"
        onClick={() => setDismissed(true)}
      >
        Dismiss
      </button>
    </div>
  );
}
