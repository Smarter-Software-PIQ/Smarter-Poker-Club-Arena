/**
 * The cap `fn_set_club_lobby_message` enforces server-side. One constant, so
 * the counter under the box and the server agree about what fits.
 */
export const CLUB_ENTRY_MESSAGE_MAX = 240;

export interface ClubEntryMessageProps {
  clubId: string;
  clubName: string;
  /** Owner, co-owner, admin or manager: may write the message. */
  canEdit: boolean;
  /** Keeps the lobby's club object the one source after a staff save. */
  onMessageSaved?: (message: string | null) => void;
  /** Opens the club announcements page. */
  onOpenAnnouncements: () => void;
  /** House toast layer. Title Case and em dash rules are applied there. */
  onToast: (kind: 'success' | 'error', text: string) => void;
}

/**
 * Permanently retired entry popup (owner direction, Dan 2026-12-12):
 * players joining or entering any club must never be shown a "Club Message"
 * popup. The Club Message is shown inline under the Player Wallet Balance in
 * `<LobbyClubMessageRow>` and edited by staff in `<ClubMessageEditorHost>`.
 */
export default function ClubEntryMessage(_props: ClubEntryMessageProps) {
  return null;
}
