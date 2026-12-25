import { useClubMessageStore, clubMessageAccessKey } from '../../stores/useClubMessageStore';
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
  message,
  canEdit,
}: {
  userId?: string;
  clubId?: string;
  clubName?: string;
  /** The club's saved message, as loaded with the club. */
  message?: string | null;
  /** Club staff, as the lobby already knows them. */
  canEdit?: boolean;
}) {
  const saved = useClubMessageStore((state) => (clubId ? state.saved[clubId] : undefined));
  const serverAccess = useClubMessageStore((state) =>
    userId && clubId ? state.access[clubMessageAccessKey(userId, clubId)] : undefined
  );
  const openEditor = useClubMessageStore((state) => state.openEditor);

  // A save made in this session wins over the copy that loaded with the club.
  const text = (saved !== undefined ? saved : message)?.trim() || '';
  const mayWrite = Boolean(clubId) && (Boolean(canEdit) || serverAccess === true);
  if (!clubId || (!text && !mayWrite)) return null;

  return (
    <div className="lobby-club-message" role="note" aria-label="Club Message">
      <svg
        width="22"
        height="22"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M4 5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-8l-5 4v-4H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z" />
        <path d="M7.5 9.5h9M7.5 13h6" />
      </svg>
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
          onClick={() => openEditor({ clubId, clubName })}
        >
          Edit
        </button>
      )}
    </div>
  );
}
