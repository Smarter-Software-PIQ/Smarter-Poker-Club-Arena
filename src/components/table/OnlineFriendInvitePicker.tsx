/**
 * INVITE TO GAME - the one popup every Invite button opens (2027-01-01).
 *
 * Reusable in two modes:
 *   - mode="modal"  : standalone native <dialog> hosting SpadeConsole: Share
 *                     Link, then Share With Player (lobbies, tournaments, tables)
 *   - mode="inline" : the player list alone, inside another surface (the
 *                     Invite A Friend popup, HeadsUpWaitingModal)
 *
 * Live online status comes from useProfilePresence (fn_profile_presence), and
 * from the same rule in the list's own read until that answers. Online players
 * sort first, then the ones this player invited lately. One tap invites one
 * player, the players chosen, or everyone online in the list shown. What the
 * server did is said in the popup itself: a toast would sit behind the dialog,
 * which is how a closed share sheet came to look like a dead button.
 */

import { NotedPlayerMark } from '../common/PlayerNoteMarker';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuthUser } from '../../hooks/useAuthUser';
import { useIsMounted } from '../../hooks/useIsMounted';
import { useProfilePresence } from '../../hooks/useProfilePresence';
import { PlayerAvatar } from '../avatars/PlayerAvatar';
import { getAvatarWithFallback } from '../../utils/avatarGenerator';
import { SpadeConsole } from '../console/SpadeConsole';
import {
  MAX_INVITES_PER_TAP,
  compareInvitableSource,
  describeGameInvites,
  fetchInvitableContacts,
  GAME_NOT_OPEN_FOR_INVITES,
  GameInviteRefused,
  sendGameInvites,
  type InvitableContact,
  type InvitableContactSource,
  type TableInviteKind,
} from '../../services/TableInviteService';
import { gameInviteText, hasShareSheet, shareLink, shareOutcomeLine } from '../../lib/share';
import { ShareLinkFallback } from '../common/ShareLinkFallback';
import './OnlineFriendInvitePicker.css';

export interface OnlineFriendInvitePickerProps {
  /** 'modal' renders inside a native <dialog>; 'inline' embeds directly in parent layout. */
  mode?: 'modal' | 'inline';
  /** Controls visibility when mode === 'modal' (default true). */
  isOpen?: boolean;
  /** Called when modal is dismissed via Close, Esc, or backdrop click. */
  onClose?: () => void;
  /** Current user ID (falls back to signed-in auth user if omitted). */
  senderUserId?: string | null;
  /** Target game type. */
  kind: TableInviteKind;
  /** Cash or seat-first table ID. */
  tableId?: string | null;
  /** Tournament ID when inviting to a tournament. */
  tournamentId?: string | null;
  /** Cluster ID for Lightning or clustered cash tables. */
  clusterId?: string | null;
  /** Optional club ID to include active clubmates alongside accepted friends. */
  clubId?: string | null;
  /** Display name of the table or event. */
  tableName: string;
  /** Sender's club invite code, carried in the deep link as `?i=`. */
  inviteCode?: string | null;
  /** Heads Up seat-hold token, carried in the deep link as `?invite=`. */
  inviteToken?: string | null;
  /** The game's own link, shared from the top of the popup. */
  share?: { url: string; source: string } | null;
  /** Fired once for each player an invite was delivered to. */
  onInviteSent?: (contact: InvitableContact) => void;
}

const SOURCE_LABEL: Record<InvitableContactSource, string> = {
  upline: 'Upline',
  downline: 'Downline',
  friend: 'Friend',
  clubmate: 'Clubmate',
};

/** An owner's downline is the whole club: search finds the rest. */
const MAX_ROWS = 60;
/** Players whose online dot is re-asked while the list is open. */
const MAX_WATCHED = 200;

interface EnrichedContact extends InvitableContact {
  isOnline: boolean;
}

function eyebrowForKind(kind: TableInviteKind): string {
  if (kind === 'lightning') return 'Lightning Invite';
  if (kind === 'tournament') return 'Tournament Invite';
  return 'Table Invite';
}

const HERE_LABEL = { playing: 'In This Game', seen: 'Seen', sent: 'Invited' } as const;

export function OnlineFriendInvitePicker({
  mode = 'modal',
  isOpen = true,
  onClose,
  senderUserId,
  kind,
  tableId,
  tournamentId,
  clusterId,
  clubId,
  tableName,
  inviteCode,
  inviteToken,
  share = null,
  onInviteSent,
}: OnlineFriendInvitePickerProps) {
  const { user } = useAuthUser();
  const isMounted = useIsMounted();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const effectiveSenderId = (senderUserId ?? user?.id ?? '').trim();

  const isVisible = mode === 'inline' ? true : isOpen;
  const game = useMemo(
    () => ({ kind, tableId, tournamentId, clusterId, inviteCode, inviteToken }),
    [kind, tableId, tournamentId, clusterId, inviteCode, inviteToken]
  );

  const [contacts, setContacts] = useState<InvitableContact[]>([]);
  /** The server left somebody out: a search asks it, not only the rows here. */
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [onlineOnly, setOnlineOnly] = useState(false);
  const [lineFilter, setLineFilter] = useState<'upline' | 'downline' | null>(null);
  /** The players one send is out for; empty when idle. */
  const [sendingIds, setSendingIds] = useState<ReadonlySet<string>>(() => new Set());
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [outcome, setOutcome] = useState<{ tone: 'good' | 'bad'; text: string } | null>(null);
  const [fallbackUrl, setFallbackUrl] = useState('');
  const sendingRef = useRef(false);

  useEffect(() => {
    setSelectedIds(new Set());
    setOutcome(null);
    setFallbackUrl('');
  }, [game, isOpen]);

  // Sync native <dialog> visibility in modal mode.
  useEffect(() => {
    if (mode !== 'modal') return;
    if (!isOpen) setSearchQuery('');
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (isOpen) {
      if (!dialog.open && dialog.isConnected && typeof dialog.showModal === 'function') {
        try {
          dialog.showModal();
        } catch {
          /* ignore InvalidStateError if already open or detached */
        }
      }
    } else if (dialog.open && typeof dialog.close === 'function') {
      dialog.close();
    }
  }, [mode, isOpen]);

  // Listen for native <dialog> close (Esc, backdrop light dismiss, programmatic close).
  useEffect(() => {
    if (mode !== 'modal') return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handleClose = () => {
      dialog.returnValue = '';
      onCloseRef.current?.();
    };
    dialog.addEventListener('close', handleClose);
    return () => dialog.removeEventListener('close', handleClose);
  }, [mode]);

  // Progressive backdrop dismiss for browsers without closedby="any".
  useEffect(() => {
    if (mode !== 'modal') return;
    const dialog = dialogRef.current;
    if (!dialog || typeof HTMLDialogElement === 'undefined') return;
    if ('closedBy' in HTMLDialogElement.prototype) return;

    const outside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    const onPointerDown = (e: PointerEvent) => {
      pressedOutside = outside(e);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (pressedOutside && outside(e) && dialog.open) {
        dialog.close();
      }
      pressedOutside = false;
    };
    dialog.addEventListener('pointerdown', onPointerDown);
    dialog.addEventListener('pointerup', onPointerUp);
    return () => {
      dialog.removeEventListener('pointerdown', onPointerDown);
      dialog.removeEventListener('pointerup', onPointerUp);
    };
  }, [mode]);

  // Who can be brought to this game, read whenever the list opens.
  useEffect(() => {
    if (!isVisible) return;
    if (!effectiveSenderId) {
      setContacts([]);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setLoadError(null);

    fetchInvitableContacts(game, clubId)
      .then((list) => {
        if (cancelled || !isMounted.current) return;
        setContacts(list.contacts);
        setMore(list.more);
        setLoading(false);
      })
      .catch((error: unknown) => {
        if (cancelled || !isMounted.current) return;
        setContacts([]);
        setLoadError(
          error instanceof GameInviteRefused && error.reason === 'not_found'
            ? GAME_NOT_OPEN_FOR_INVITES
            : 'Could Not Load Players Right Now. Please Try Again.'
        );
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isVisible, effectiveSenderId, clubId, game, isMounted]);

  const searchFor = searchQuery.trim();
  useEffect(() => {
    if (!isVisible || !more || searchFor.length < 2) return undefined;
    let current = true;
    const timer = window.setTimeout(() => {
      fetchInvitableContacts(game, clubId, searchFor)
        .then(({ contacts: found }) => {
          if (!current) return;
          setContacts((prev) => {
            const known = new Set(prev.map((c) => c.userId));
            return [...prev, ...found.filter((c) => !known.has(c.userId))];
          });
        })
        // Reported by the reader; the players already listed stay searchable.
        .catch(() => undefined);
    }, 300);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [isVisible, more, searchFor, game, clubId]);

  // The list arrives online first, so the watched ones are those who matter.
  const contactIds = useMemo(
    () => (isVisible ? contacts.slice(0, MAX_WATCHED).map((c) => c.userId) : []),
    [isVisible, contacts]
  );
  const livePresence = useProfilePresence(contactIds);

  const enrichedContacts = useMemo<EnrichedContact[]>(() => {
    return contacts
      .map((contact) => ({
        ...contact,
        isOnline: livePresence.get(contact.userId) ?? contact.online === true,
      }))
      .sort((a, b) => {
        if (a.isOnline !== b.isOnline) return a.isOnline ? -1 : 1;
        const recent = (b.lastInvitedAtMs ?? 0) - (a.lastInvitedAtMs ?? 0);
        if (recent !== 0) return recent;
        if (a.source !== b.source) return compareInvitableSource(a, b);
        return a.displayName.localeCompare(b.displayName);
      });
  }, [contacts, livePresence]);

  const onlineCount = useMemo(
    () => enrichedContacts.filter((c) => c.isOnline).length,
    [enrichedContacts]
  );

  const filteredContacts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return enrichedContacts.filter((contact) => {
      if (onlineOnly && !contact.isOnline) return false;
      if (lineFilter && contact.source !== lineFilter) return false;
      if (!q) return true;
      return (
        contact.displayName.toLowerCase().includes(q) || contact.username.toLowerCase().includes(q)
      );
    });
  }, [enrichedContacts, lineFilter, onlineOnly, searchQuery]);
  const hasLine = contacts.some((c) => c.source === 'upline' || c.source === 'downline');
  const shownContacts = filteredContacts.slice(0, MAX_ROWS);

  /* Everyone the big key would reach: online, in the list as filtered, and not
     in this game or invited to it already. */
  const onlineToInvite = useMemo(
    () => filteredContacts.filter((c) => c.isOnline && !c.here),
    [filteredContacts]
  );
  const chosen = useMemo(
    () => contacts.filter((c) => selectedIds.has(c.userId) && !c.here),
    [contacts, selectedIds]
  );
  const group = (chosen.length > 0 ? chosen : onlineToInvite).slice(0, MAX_INVITES_PER_TAP);
  const showGroupKey = chosen.length > 0 || onlineToInvite.length > 1;

  const invite = useCallback(
    async (people: readonly InvitableContact[]) => {
      if (sendingRef.current || people.length === 0) return;
      sendingRef.current = true;
      setOutcome(null);
      setSendingIds(new Set(people.map((c) => c.userId)));
      try {
        const result = await sendGameInvites(
          game,
          people.map((c) => c.userId)
        );
        if (!isMounted.current) return;
        setOutcome(describeGameInvites(result, people[0].displayName, Boolean(share)));
        if (!result.ok) return;
        const now = Date.now();
        const settled = new Map<string, InvitableContact['here']>();
        for (const [id, status] of result.statuses) {
          if (status === 'sent' || status === 'already_sent') settled.set(id, 'sent');
          else if (status === 'already_playing') settled.set(id, 'playing');
        }
        setContacts((prev) =>
          prev.map((c) =>
            settled.has(c.userId)
              ? { ...c, here: settled.get(c.userId), lastInvitedAtMs: c.lastInvitedAtMs ?? now }
              : c
          )
        );
        setSelectedIds(new Set());
        for (const contact of people) {
          if (result.statuses.get(contact.userId) === 'sent') onInviteSent?.(contact);
        }
      } finally {
        sendingRef.current = false;
        if (isMounted.current) setSendingIds(new Set());
      }
    },
    [game, isMounted, onInviteSent, share]
  );

  const toggleChosen = (id: string) =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const shareGameLink = async () => {
    if (!share) return;
    setFallbackUrl('');
    const answer = await shareLink({
      source: share.source,
      title: tableName || 'Club Arena Game',
      text: gameInviteText(tableName),
      url: share.url,
    });
    if (!isMounted.current) return;
    setOutcome({ tone: answer === 'failed' ? 'bad' : 'good', text: shareOutcomeLine(answer) });
    if (answer === 'failed') setFallbackUrl(share.url);
  };

  const pickerBody = (
    <div
      className={`friend-invite-picker${mode === 'inline' ? ' friend-invite-picker--inline' : ''}`}
      data-testid="online-friend-invite-picker"
    >
      {mode === 'inline' && (
        <div className="friend-invite-picker__inline-header">
          <div className="friend-invite-picker__inline-title-group">
            <h3 className="friend-invite-picker__inline-title">Share With Player</h3>
            <span className="friend-invite-picker__online-pill">
              <span
                className="friend-invite-picker__dot friend-invite-picker__dot--online"
                aria-hidden="true"
              />
              {onlineCount} Online
            </span>
          </div>
        </div>
      )}

      <div className="friend-invite-picker__controls">
        <div className="friend-invite-picker__search-wrap">
          <svg
            className="friend-invite-picker__search-icon"
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="8" />
            <path d="m21 21-4.3-4.3" />
          </svg>
          <input
            type="search"
            className="friend-invite-picker__search"
            placeholder="Search Players"
            aria-label="Search Players"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>
      </div>

      <div className="friend-invite-picker__line" role="group" aria-label="Show">
        <button
          type="button"
          className={`friend-invite-picker__toggle ${onlineOnly ? 'friend-invite-picker__toggle--active' : ''}`}
          aria-pressed={onlineOnly}
          onClick={() => setOnlineOnly((prev) => !prev)}
        >
          Online Only
        </button>
        {hasLine &&
          (['upline', 'downline'] as const).map((side) => (
            <button
              key={side}
              type="button"
              className={`friend-invite-picker__toggle ${lineFilter === side ? 'friend-invite-picker__toggle--active' : ''}`}
              aria-pressed={lineFilter === side}
              onClick={() => setLineFilter((prev) => (prev === side ? null : side))}
            >
              {side === 'upline' ? 'My Upline' : 'My Downline'}
            </button>
          ))}
      </div>

      {loadError && (
        <div className="friend-invite-picker__error" role="alert">
          {loadError}
        </div>
      )}

      {showGroupKey && (
        <button
          type="button"
          className="friend-invite-picker__invite-btn friend-invite-picker__group-btn"
          disabled={sendingIds.size > 0}
          aria-busy={sendingIds.size > 1 || undefined}
          onClick={() => void invite(group)}
        >
          {sendingIds.size > 1
            ? 'Sending...'
            : chosen.length > 0
              ? `Invite ${group.length} Chosen ${group.length === 1 ? 'Player' : 'Players'}`
              : onlineToInvite.length > group.length
                ? `Invite The First ${group.length} Online`
                : `Invite All ${group.length} Online`}
        </button>
      )}

      {outcome && (
        <div
          className={`friend-invite-picker__outcome friend-invite-picker__outcome--${outcome.tone}`}
          role={outcome.tone === 'bad' ? 'alert' : 'status'}
        >
          {outcome.text}
        </div>
      )}
      {fallbackUrl && <ShareLinkFallback url={fallbackUrl} label="Game Invite Link" />}

      <div className="friend-invite-picker__list" role="list" aria-label="Invitable Players">
        {loading ? (
          <div className="friend-invite-picker__state" role="status">
            Loading Players...
          </div>
        ) : loadError ? null : filteredContacts.length === 0 ? (
          <div className="friend-invite-picker__state">
            {searchQuery.trim()
              ? 'No Players Match Your Search.'
              : lineFilter && !onlineOnly
                ? `No ${SOURCE_LABEL[lineFilter]} In This Club Yet.`
                : onlineOnly
                  ? 'Nobody Here Is Online Right Now.'
                  : 'No Players To Invite Yet.'}
          </div>
        ) : (
          shownContacts.map((contact) => {
            const isSending = sendingIds.has(contact.userId);
            const isChosen = selectedIds.has(contact.userId);
            const roleLabel =
              contact.depth && contact.depth > 1
                ? `${SOURCE_LABEL[contact.source]} ${contact.depth}`
                : SOURCE_LABEL[contact.source];
            const statusText = contact.isOnline ? 'Online Now' : 'Offline';

            return (
              <div
                key={contact.userId}
                className="friend-invite-picker__row"
                role="listitem"
                data-user-id={contact.userId}
                data-online={contact.isOnline ? 'true' : 'false'}
                data-here={contact.here}
              >
                <button
                  type="button"
                  className="friend-invite-picker__choose"
                  aria-pressed={isChosen}
                  aria-label={`Choose ${contact.displayName}`}
                  disabled={Boolean(contact.here) || sendingIds.size > 0}
                  onClick={() => toggleChosen(contact.userId)}
                />
                <div className="friend-invite-picker__avatar-wrap">
                  <PlayerAvatar
                    src={getAvatarWithFallback(
                      contact.avatarUrl,
                      contact.userId,
                      contact.displayName,
                      36
                    )}
                    name={contact.displayName}
                    size="sm"
                    vipTier={contact.vipTier}
                    level={contact.level}
                    presenceStatus={contact.isOnline ? 'online' : 'offline'}
                    showPresence={true}
                    showLevelBadge={false}
                    showVipRing={!!contact.vipTier}
                  />
                </div>

                <div className="friend-invite-picker__meta">
                  <span className="friend-invite-picker__name">
                    <NotedPlayerMark playerId={contact.userId} />
                    {contact.displayName}
                  </span>
                  <span className="friend-invite-picker__sub">
                    <span
                      className={`friend-invite-picker__dot ${
                        contact.isOnline
                          ? 'friend-invite-picker__dot--online'
                          : 'friend-invite-picker__dot--offline'
                      }`}
                      aria-hidden="true"
                    />
                    <span>{statusText}</span>
                    <span className="friend-invite-picker__sep" aria-hidden="true">
                      /
                    </span>
                    <span>{roleLabel}</span>
                  </span>
                </div>

                {contact.here ? (
                  <span
                    className={`friend-invite-picker__here friend-invite-picker__here--${contact.here}`}
                  >
                    {HERE_LABEL[contact.here]}
                  </span>
                ) : (
                  <button
                    type="button"
                    className="friend-invite-picker__invite-btn"
                    disabled={sendingIds.size > 0}
                    aria-busy={isSending || undefined}
                    aria-label={`Invite ${contact.displayName}`}
                    onClick={() => void invite([contact])}
                  >
                    {isSending ? 'Sending...' : 'Invite'}
                  </button>
                )}
              </div>
            );
          })
        )}
      </div>
      {filteredContacts.length > shownContacts.length && (
        <div className="friend-invite-picker__state">
          {`Showing ${shownContacts.length} Of ${filteredContacts.length.toLocaleString()}. Search To Find Anyone Else.`}
        </div>
      )}
    </div>
  );

  if (mode === 'inline') {
    return pickerBody;
  }

  return (
    <dialog
      ref={dialogRef}
      className="friend-invite-dialog"
      aria-labelledby="friend-invite-dialog-title"
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      {isOpen && (
        <div className="friend-invite-dialog__shell">
          <SpadeConsole
            as="div"
            onClose={onClose}
            eyebrow={eyebrowForKind(kind)}
            title="Invite To Game"
            titleId="friend-invite-dialog-title"
            pill={`${onlineCount} Online`}
            pillInk="blue"
            plates={{
              secondary: { label: 'Done', onClick: () => onClose?.() },
              ...(share
                ? {
                    primary: {
                      ink: 'white' as const,
                      label: hasShareSheet() ? 'Share Link' : 'Copy Link',
                      onClick: () => void shareGameLink(),
                    },
                  }
                : {}),
            }}
          >
            <p className="friend-invite-dialog__caption">{tableName || 'This Table'}</p>
            {pickerBody}
          </SpadeConsole>
        </div>
      )}
    </dialog>
  );
}

export default OnlineFriendInvitePicker;
