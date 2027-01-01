import './LobbyIcon.css';
import type { DownlineFailure } from '../../hooks/useDownlineMessage';
import {
  type DownlineMessage,
  useClubMessageStore,
  clubMessageAccessKey,
} from '../../stores/useClubMessageStore';
import { titleCase } from '../../utils/titleCase';
import './LobbyClubMessageRow.css';

// Split only complete North American numbers, preserving visible formatting.
// Never interpret a URL, a suffix of an ID or markup as an SMS destination.
const PHONE =
  /(^|[\s:,;])((?:\+?1[ .-]?)?(?:\([2-9]\d{2}\)|[2-9]\d{2})[ .-]?[2-9]\d{2}[ .-]?\d{4})(?![\w@/]|[.-]\d)/g;

function clubMessageText(text: string) {
  return titleCase(text)
    .split(PHONE)
    .map((part, index) => {
      // split emits the text, boundary and number in groups of three.
      if (index % 3 !== 2) return part;
      const number = part.replace(/\D/g, '').slice(-10);
      return (
        <a
          key={index}
          className="lobby-club-message__sms"
          href={'sms:+1' + number}
          aria-label={'Text ' + part}
        >
          {part}
        </a>
      );
    });
}

/**
 * THE CLUB MESSAGE, UNDER THE WALLET (Dan 2026-12-06).
 *
 * "Under the Player Wallet Balance should be a space for the Club Message,
 * the spot that the club owner can manually add any message for all players
 * to see when they log in."
 *
 * Every player reads it. Whoever may write it (the club's owner, co-owners
 * and admins, and the owner of the union the club plays in) taps the same row
 * to change it, and sees the row even while it is empty so there is always a
 * place to write the first one. A player is never shown an empty row.
 */
export function LobbyClubMessageRow({
  userId,
  clubId,
  clubName,
  downline,
  message,
  canEdit,
}: {
  userId?: string;
  clubId?: string;
  clubName?: string;
  /** The club's saved message, as loaded with the club. */
  downline?: DownlineMessage | DownlineFailure | null;
  message?: string | null;
  /** Club staff, as the lobby already knows them. */
  canEdit?: boolean;
}) {
  const saved = useClubMessageStore((state) => (clubId ? state.saved[clubId] : undefined));
  const serverAccess = useClubMessageStore((state) =>
    userId && clubId ? state.access[clubMessageAccessKey(userId, clubId)] : undefined
  );
  const openEditor = useClubMessageStore((state) => state.openEditor);

  // A pending or failed lookup is not permission to route SMS to the owner.
  if (downline === null) return null;
  if (downline && 'retry' in downline) {
    return (
      <div className="lobby-club-message" role="status">
        <span aria-hidden="true" className="lobby-icon lobby-icon--message" />
        <span className="lobby-club-message__copy">Could Not Load Club Message</span>
        <button type="button" className="lobby-club-message__edit" onClick={downline.retry}>
          Retry
        </button>
      </div>
    );
  }

  // A save made in this session wins over the copy that loaded with the club.
  const scoped = downline?.viewer === userId ? downline : null;
  const base = (saved !== undefined ? saved : message)?.trim() || '';
  const text = scoped?.message || base;
  const mayWrite =
    Boolean(clubId) && (scoped?.can_edit || Boolean(canEdit) || serverAccess === true);
  if (!clubId || (!text && !mayWrite)) return null;

  return (
    <div className="lobby-club-message" role="note" aria-label="Club Message">
      <span aria-hidden="true" className="lobby-icon lobby-icon--message" />
      <span className="lobby-club-message__copy">
        <span className="lobby-club-message__label">Club Message</span>
        <span
          className={`lobby-club-message__text${text ? '' : ' lobby-club-message__text--empty'}`}
        >
          {text ? clubMessageText(text) : 'Tap To Write A Message For Your Players'}
        </span>
      </span>
      {mayWrite && (
        <button
          type="button"
          className="lobby-club-message__edit"
          aria-label={text ? 'Edit Club Message' : 'Write Club Message'}
          onClick={() =>
            openEditor(
              scoped?.can_edit ? { clubId, clubName, downlineViewer: userId } : { clubId, clubName }
            )
          }
        >
          Edit
        </button>
      )}
    </div>
  );
}
