/**
 * WAITING FOR FRIENDS IN A PRIVATE SPIN OR PRIVATE HEADS-UP (2026-12-31)
 *
 * The whole table page while a player-created private match has an open seat:
 * who is here, when the server gives the buy-in back if nobody comes, and the
 * ways to act on it. The creator can share, invite, remind and close; a seated
 * friend can leave. It replaces the pop-up the creator used to get
 * (PrivateGameInviteModal's held step), which named no refund time and closed
 * the match on one tap. "See The Table" uncovers the felt.
 *
 * Every time shown is the server's (lib/privateMatchWait.ts). With no answer
 * from the server the page says so and shows no clock.
 *
 * #SmarterDesign from shared, approved parts only: the ArenaWorkspaceHeader
 * mast, the Cobalt break card's bevelled frame and steel key
 * (TournamentCobaltFrame), the break clock's recessed window, the registration
 * pill (TournamentRegisterButton), the reward stage's lighting and the felt's
 * own EMPTY seat coin. One rim; nothing is a box inside a box.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from 'react';
import ArenaWorkspaceHeader from '../lobby/ArenaWorkspaceHeader';
import { TournamentCobaltFrame } from '../tournament/TournamentCobaltFrame';
import { TournamentRegisterButton } from '../tournament/TournamentRegisterButton';
import '../member-rewards/RewardStage.css';
import { useIsMounted } from '../../hooks/useIsMounted';
import {
  copyText,
  gameInviteText,
  hasShareSheet,
  shareButtonLabel,
  shareLink,
} from '../../lib/share';
import {
  closePrivateMatchRefusal,
  formatRefundCountdown,
  refundRemainingMs,
  type PrivateMatchPromise,
} from '../../lib/privateMatchWait';
import type { ClosePrivateMatchResult, PrivateMatchFormat } from '../../lib/privateSeatFirstMatch';
import {
  noteFriendInvited,
  readInvitedFriends,
  remindFriends,
  remindStatus,
} from '../../lib/privateMatchReminders';
import { getAvatarWithFallback, handleAvatarImageError } from '../../utils/avatarGenerator';
import { exactChips } from '../../utils/format';
import { ShareLinkFallback } from '../common/ShareLinkFallback';
import { OnlineFriendInvitePicker } from './OnlineFriendInvitePicker';
import spinEmblem from '../lobby/console-art/spin-chip.webp';
import headsUpEmblem from '../lobby/console-art/sit-chip.webp';
import chipsArt from '../lobby/console-art/reward-chips.webp';
import './PrivateMatchWaitScreen.css';

export interface PrivateWaitPlayer {
  id: string;
  name: string;
  avatar?: string | null;
}

/** How the wait ended, when it ended without a game. */
export type PrivateWaitEnding =
  /** This player closed it; the server's own refund count. */
  | { kind: 'closed'; refundedCount: number }
  | { kind: 'already_closed' }
  /** A friend's match, closed by the player who created it. */
  | { kind: 'closed_by_creator' }
  /** A server sweep cancelled and refunded it. */
  | { kind: 'refunded' }
  /** Cancelled and refunded, and the server has not said by whom. */
  | { kind: 'cancelled' }
  /** The friend left their own seat; `detail` is the refund in the leave door's own words. */
  | { kind: 'left'; detail: string };

export type PrivateWaitStep = 'waiting' | 'confirm';

export interface PrivateMatchWaitScreenProps {
  format: PrivateMatchFormat;
  eventName: string;
  /** What this player paid for the seat, in chips. */
  buyIn: number;
  isCreator: boolean;
  inviterName: string | null;
  seats: number;
  players: readonly PrivateWaitPlayer[];
  heroId: string;
  heroName: string;
  /** The server's refund promise, or null while there is none. */
  promise: PrivateMatchPromise | null;
  promiseStatus: 'loading' | 'ready' | 'unavailable' | 'error';
  onRetryPromise: () => void;
  /** A maintenance break is on: refunds and closing are paused by the server. */
  maintenance: boolean;
  online: boolean;
  inviteUrl: string;
  invite: {
    tableId: string;
    tournamentId: string;
    clubId?: string | null;
    inviteCode?: string | null;
    inviteToken?: string | null;
  };
  ending: PrivateWaitEnding | null;
  step: PrivateWaitStep;
  onStep: (step: PrivateWaitStep) => void;
  /** Close (creator) or leave (friend). Resolves with the server's answer. */
  onEndSeat: () => Promise<ClosePrivateMatchResult>;
  onSeeTable: () => void;
  onBackToLobby: () => void;
  onNotify?: (kind: 'success' | 'info', message: string) => void;
}

/** The break card's steel key: the same frame its View Table and Add On keys wear. */
function SteelKey({ children, className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className={`private-wait__steel ${className}`} {...props}>
      <TournamentCobaltFrame variant="silver" />
      {children}
    </button>
  );
}

/** The recessed lit window of the approved break clock, with live words in it. */
function LitWindow({
  label,
  children,
  note,
}: {
  label: string;
  children: ReactNode;
  note?: string;
}) {
  return (
    <div className="private-wait__window" data-testid="private-wait-refund">
      <span className="private-wait__window-label">{label}</span>
      {children}
      {note && <span className="private-wait__window-note">{note}</span>}
    </div>
  );
}

const instantLabel = (atMs: number) =>
  new Date(atMs).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

export function PrivateMatchWaitScreen({
  format,
  eventName,
  buyIn,
  isCreator,
  inviterName,
  seats,
  players,
  heroId,
  heroName,
  promise,
  promiseStatus,
  onRetryPromise,
  maintenance,
  online,
  inviteUrl,
  invite,
  ending,
  step,
  onStep,
  onEndSeat,
  onSeeTable,
  onBackToLobby,
  onNotify,
}: PrivateMatchWaitScreenProps) {
  const isSpin = format === 'spin';
  const isMounted = useIsMounted();
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [refusal, setRefusal] = useState<{ text: string; canRetry: boolean } | null>(null);
  const [copied, setCopied] = useState(false);
  const [fallbackUrl, setFallbackUrl] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [invited, setInvited] = useState(() => readInvitedFriends(heroId, invite.tournamentId));
  const [reminding, setReminding] = useState(false);
  const remindingRef = useRef(false);
  const [remindNote, setRemindNote] = useState<string | null>(null);

  // One tick a second for the clock on screen. The instant it counts to is the server's.
  useEffect(() => {
    if (ending) return;
    const tick = () => setNow(Date.now());
    const id = window.setInterval(tick, 1000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [ending]);

  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const shownStep = ending ? 'ended' : step;
  const firstStepRef = useRef(shownStep);
  useEffect(() => {
    if (firstStepRef.current === shownStep) return;
    firstStepRef.current = shownStep;
    headingRef.current?.focus();
  }, [shownStep]);

  const open = Math.max(0, seats - players.length);
  const full = open === 0 || promise?.state === 'starting' || promise?.state === 'started';
  const paused = maintenance || promise?.frozen === true;
  const left = full ? null : refundRemainingMs(promise, now);
  const refundAtMs =
    promise?.refundDueAtMs == null ? null : promise.refundDueAtMs + promise.clockOffsetMs;
  const comes = buyIn === 1 ? 'Comes' : 'Come';
  const paid = `${exactChips(buyIn)} ${buyIn === 1 ? 'Chip' : 'Chips'}`;
  const checkMinutes = Math.max(1, Math.round((promise?.checkedEverySeconds ?? 600) / 60));
  const checkWord = checkMinutes === 1 ? 'Minute' : `${checkMinutes} Minutes`;

  const share = useCallback(async () => {
    setFallbackUrl('');
    const outcome = await shareLink({
      source: 'PrivateMatchWaitScreen.share',
      title: eventName,
      text: gameInviteText(eventName),
      url: inviteUrl,
    });
    if (outcome === 'copied') {
      setCopied(true);
      onNotify?.('success', 'Game Invite Link Copied');
    } else if (outcome === 'shared') onNotify?.('success', 'Game Invite Link Shared');
    else if (outcome === 'failed') setFallbackUrl(inviteUrl);
  }, [eventName, inviteUrl, onNotify]);

  const copy = useCallback(async () => {
    setFallbackUrl('');
    if (await copyText(inviteUrl, 'PrivateMatchWaitScreen.copy')) {
      setCopied(true);
      onNotify?.('success', 'Game Invite Link Copied');
    } else setFallbackUrl(inviteUrl);
  }, [inviteUrl, onNotify]);

  const seatedIds = useMemo(() => players.map((p) => p.id), [players]);
  const remind = remindStatus(invited, seatedIds, now);

  const sendReminders = async () => {
    if (remind.kind !== 'ready' || remindingRef.current) return;
    remindingRef.current = true;
    setReminding(true);
    setRemindNote(null);
    try {
      const result = await remindFriends(
        {
          ...invite,
          senderUserId: heroId,
          senderName: heroName,
          kind: 'tournament',
          tableName: eventName,
        },
        remind.friends
      );
      if (!isMounted.current) return;
      setInvited(result.invited);
      setRemindNote(
        result.sent > 0
          ? `Reminder Sent To ${result.sent} ${result.sent === 1 ? 'Friend' : 'Friends'}. Anyone Who Turned Table Invites Off Is Not Notified.`
          : (result.refusal ?? 'The Reminder Could Not Be Sent. Please Try Again.')
      );
    } catch {
      if (isMounted.current) setRemindNote('The Reminder Could Not Be Sent. Please Try Again.');
    } finally {
      remindingRef.current = false;
      if (isMounted.current) setReminding(false);
    }
  };

  const endSeat = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setRefusal(null);
    try {
      const answer = await onEndSeat();
      if (isMounted.current && !answer.ok) setRefusal(closePrivateMatchRefusal(answer.reason));
    } catch {
      if (isMounted.current) setRefusal(closePrivateMatchRefusal('unconfirmed'));
    } finally {
      busyRef.current = false;
      if (isMounted.current) setBusy(false);
    }
  };

  const matchName = isSpin ? 'Private Spin' : 'Private Heads-Up';

  const emblem = isSpin ? spinEmblem : headsUpEmblem;
  /** The match's own chip, lit like a reward on its table (RewardStage.css). */
  const medal = (
    <div className="private-wait__medal" aria-hidden="true">
      <span className="reward-stage__rays" />
      <span className="reward-stage__halo" />
      <img className="reward-stage__mirror" src={emblem} alt="" />
      <span className="reward-stage__object">
        <img src={emblem} alt="" />
      </span>
    </div>
  );

  let body: ReactNode;
  let heading: string;
  if (ending) {
    const title =
      ending.kind === 'left'
        ? 'You Left Your Seat'
        : ending.kind === 'closed' ||
            ending.kind === 'already_closed' ||
            ending.kind === 'closed_by_creator'
          ? 'Match Closed'
          : 'Match Refunded';
    const line = {
      closed: 'The Match Is Closed For Good. Every Seated Player Got Their Buy-In Back.',
      already_closed: 'It Was Already Closed, So Nothing More Was Sent.',
      closed_by_creator: `${inviterName ?? 'The Player Who Created It'} Closed This Match. Your Chips Are Back In Your Wallet.`,
      refunded: 'It Did Not Fill In Time. Your Chips Are Back In Your Wallet.',
      cancelled: 'This Match Was Cancelled Before It Started. Your Buy-In Was Refunded.',
      left: `${ending.kind === 'left' ? ending.detail : ''} The Match Is Still Open For The Other Players.`.trim(),
    }[ending.kind];
    heading = title;
    body = (
      <>
        {medal}
        <LitWindow
          label={ending.kind === 'already_closed' ? 'Already Refunded' : 'Refunded To You'}
          note={
            ending.kind === 'closed' && ending.refundedCount > 1
              ? `${ending.refundedCount} Players Refunded`
              : undefined
          }
        >
          <strong className="private-wait__figure" role="status">
            {paid}
          </strong>
        </LitWindow>
        <p className="private-wait__copy">{line}</p>
        <div className="private-wait__keys">
          <TournamentRegisterButton onClick={onBackToLobby}>Back To Lobby</TournamentRegisterButton>
        </div>
      </>
    );
  } else if (step === 'confirm') {
    const friendsSeated = Math.max(0, players.length - 1);
    heading = isCreator ? 'Close This Match?' : 'Leave Your Seat?';
    const act = isCreator ? 'Close And Refund' : 'Leave And Refund';
    body = (
      <>
        {medal}
        <LitWindow
          label="Comes Back To You"
          note={
            isCreator && friendsSeated > 0
              ? `${friendsSeated} Seated ${friendsSeated === 1 ? 'Friend' : 'Friends'} Refunded Too`
              : buyIn > 0
                ? 'Your Full Buy-In'
                : 'You Have No Seat In This Match'
          }
        >
          <strong className="private-wait__figure">{paid}</strong>
        </LitWindow>
        {refusal ? (
          <p className="private-wait__copy private-wait__copy--refused" role="alert">
            {refusal.text}
          </p>
        ) : (
          <p className="private-wait__copy">
            {isCreator
              ? 'The Match Closes For Good And The Link Stops Working.'
              : 'The Match Stays Open, And You Can Sit Down Again While A Seat Is Free.'}
          </p>
        )}
        <div className="private-wait__keys">
          {(!refusal || refusal.canRetry) && (
            <TournamentRegisterButton
              disabled={busy}
              aria-busy={busy || undefined}
              onClick={() => void endSeat()}
            >
              {busy ? (isCreator ? 'Closing...' : 'Leaving...') : refusal ? 'Try Again' : act}
            </TournamentRegisterButton>
          )}
          <SteelKey
            disabled={busy}
            onClick={() => {
              setRefusal(null);
              onStep('waiting');
            }}
          >
            Keep Waiting
          </SteelKey>
        </div>
      </>
    );
  } else {
    heading = full
      ? 'Every Seat Is Taken'
      : isCreator
        ? `Waiting For ${open} ${open === 1 ? 'Friend' : 'Friends'}`
        : `Waiting For ${open} ${open === 1 ? 'Player' : 'Players'}`;
    const notice = !online
      ? 'You Are Offline. Your Seat Is Held, And This Page Catches Up When You Reconnect.'
      : !full && paused
        ? 'Maintenance Break: Refunds And Closing Resume When It Ends. Your Seat Is Safe.'
        : null;
    body = (
      <>
        <ul className="private-wait__stage" aria-label="Seats">
          {players.map((player) => (
            <li key={player.id} className="private-wait__seat" data-seated="true">
              <span className="reward-stage__halo" aria-hidden="true" />
              <span className="arena-mast-medallion private-wait__portrait">
                <img
                  src={getAvatarWithFallback(
                    player.avatar ?? undefined,
                    player.id,
                    player.name,
                    96
                  )}
                  alt=""
                  onError={handleAvatarImageError}
                />
              </span>
              <span className="private-wait__name">
                {player.id === heroId ? 'You' : player.name}
              </span>
              <span className="private-wait__seat-state">Seated</span>
            </li>
          ))}
          {Array.from({ length: open }, (_, i) => (
            <li key={`open-${i}`} className="private-wait__seat">
              <img
                className="private-wait__coin"
                src={`${import.meta.env.BASE_URL}images/icons/empty-button.png`}
                alt=""
              />
              <span className="private-wait__name">Open Seat</span>
              <span className="private-wait__seat-state">Invite Only</span>
            </li>
          ))}
        </ul>

        {full ? (
          <LitWindow label="All Players Are Here">
            <strong className="private-wait__figure">Starting Now</strong>
          </LitWindow>
        ) : left === null ? (
          <LitWindow label="Your Buy-In">
            <strong className="private-wait__figure">{paid}</strong>
          </LitWindow>
        ) : (
          <LitWindow label={left > 0 ? 'Automatic Refund In' : 'Automatic Refund'}>
            <strong
              className="private-wait__figure"
              role="timer"
              data-testid="private-wait-countdown"
            >
              {left > 0 ? formatRefundCountdown(left) : 'Due Now'}
            </strong>
          </LitWindow>
        )}

        <p className="private-wait__copy">
          {full
            ? 'The Cards Are Dealt In A Moment.'
            : buyIn === 0
              ? 'You Have No Seat In This Match. Closing It Refunds Anyone Who Does.'
              : left === null
                ? promiseStatus === 'loading'
                  ? 'Reading The Refund Time...'
                  : `The Refund Time Is Not Available. ${isCreator ? 'Close' : 'Leave'} Any Time To Get ${paid} Back.`
                : left === 0
                  ? `${paid} Should Be Back Within About ${checkWord}.`
                  : promise?.refundBasis === 'nightly_close'
                    ? `If It Does Not Start, ${paid} ${comes} Back Soon After ${instantLabel(refundAtMs ?? now)}.`
                    : `If It Does Not Fill, ${paid} ${comes} Back Within About ${checkWord} Of Zero.`}
        </p>
        {notice && (
          <p className="private-wait__copy private-wait__copy--notice" role="status">
            {notice}
          </p>
        )}

        {!full && (
          <div className="private-wait__keys">
            {promiseStatus === 'error' && (
              <SteelKey onClick={onRetryPromise}>Check The Refund Time Again</SteelKey>
            )}
            {isCreator && (
              <>
                <TournamentRegisterButton onClick={() => void share()}>
                  {copied ? 'Link Copied' : shareButtonLabel()}
                </TournamentRegisterButton>
                <div className="private-wait__pair">
                  {hasShareSheet() && <SteelKey onClick={() => void copy()}>Copy Link</SteelKey>}
                  <SteelKey aria-expanded={pickerOpen} onClick={() => setPickerOpen((v) => !v)}>
                    {pickerOpen ? 'Hide Friends' : 'Invite Friends'}
                  </SteelKey>
                  {remind.kind !== 'nobody' && (
                    <SteelKey
                      disabled={remind.kind !== 'ready' || reminding}
                      aria-busy={reminding || undefined}
                      onClick={() => void sendReminders()}
                    >
                      {reminding
                        ? 'Reminding...'
                        : remind.kind === 'wait'
                          ? `Remind In ${formatRefundCountdown(remind.readyAtMs - now)}`
                          : remind.kind === 'spent'
                            ? 'Reminders Used'
                            : 'Remind Friends'}
                    </SteelKey>
                  )}
                </div>
                {remindNote && (
                  <p className="private-wait__copy" role="status">
                    {remindNote}
                  </p>
                )}
                {fallbackUrl && <ShareLinkFallback url={fallbackUrl} label="Game Invite Link" />}
                {pickerOpen && (
                  <OnlineFriendInvitePicker
                    mode="inline"
                    kind="tournament"
                    senderUserId={heroId}
                    senderName={heroName}
                    tableId={invite.tableId}
                    tournamentId={invite.tournamentId}
                    clubId={invite.clubId}
                    tableName={eventName}
                    inviteCode={invite.inviteCode}
                    inviteToken={invite.inviteToken}
                    onInviteSent={(contact) => {
                      setInvited(
                        noteFriendInvited(heroId, invite.tournamentId, {
                          userId: contact.userId,
                          name: contact.displayName,
                        })
                      );
                      onNotify?.('success', `Invite Sent To ${contact.displayName}`);
                    }}
                  />
                )}
              </>
            )}
            <SteelKey className="private-wait__exit" onClick={() => onStep('confirm')}>
              <img src={chipsArt} alt="" />
              <span>{isCreator ? 'Close And Refund' : 'Leave And Refund'}</span>
              <b>{paid}</b>
            </SteelKey>
          </div>
        )}
      </>
    );
  }

  return (
    <div
      className="arena-workspace private-wait"
      data-testid="private-wait-screen"
      data-step={shownStep}
    >
      <div className="private-wait__page">
        {!ending && (
          <SteelKey className="private-wait__top" onClick={onSeeTable}>
            See The Table
          </SteelKey>
        )}
        <ArenaWorkspaceHeader
          area="dashboard"
          title={matchName}
          context={eventName}
          subtitle={
            ending && ending.kind !== 'left'
              ? 'This Match Is Over'
              : isCreator
                ? 'Invite Link Only'
                : `Hosted By ${inviterName ?? 'Your Friend'}`
          }
          helpTitle={matchName}
          summary="Your Seat Is Bought And The Other Seats Are Held For Invited Friends. The Game Starts By Itself When Every Seat Is Taken. If It Never Fills, The Server Refunds Every Seated Player. You Can Remind An Invited Friend Every 5 Minutes, Up To 3 Times."
          emblem={<img className="private-wait__emblem" src={emblem} alt="" />}
        />
        <section
          className="private-wait__deck tournament-cobalt"
          aria-labelledby="private-wait-title"
          data-host={isCreator}
        >
          <TournamentCobaltFrame variant="panel" />
          <h2
            className="private-wait__title"
            id="private-wait-title"
            ref={headingRef}
            tabIndex={-1}
          >
            <span role="status">{heading}</span>
            {shownStep === 'waiting' && <small>{`${players.length} Of ${seats} Seated`}</small>}
          </h2>
          {body}
        </section>
      </div>
    </div>
  );
}

export default PrivateMatchWaitScreen;
