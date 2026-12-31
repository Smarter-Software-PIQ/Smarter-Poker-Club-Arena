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
 * #SmarterDesign: the arena workspace mast, chrome cases, ledger rows and keys
 * (.claude/skills/smarter-design). Nothing here is a painted console.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ArenaWorkspaceHeader from '../lobby/ArenaWorkspaceHeader';
import '../ops/ArenaOps.css';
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

  let body;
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
      closed:
        'The Match Is Closed For Good And The Invite Link No Longer Works. Every Seated Player Got Their Buy-In Back.',
      already_closed:
        'This Match Was Already Closed, So Nothing More Was Sent. Your Buy-In Came Back When It Closed.',
      closed_by_creator: `${inviterName ?? 'The Player Who Created It'} Closed This Match Before It Started. Your Full Buy-In Is Back In Your Wallet.`,
      refunded:
        'The Match Did Not Fill In Time, So The Server Closed It. Your Full Buy-In Is Back In Your Wallet.',
      cancelled: 'This Match Was Cancelled Before It Started. Your Buy-In Was Refunded.',
      left: `${ending.kind === 'left' ? ending.detail : ''} The Match Is Still Open For The Other Players.`.trim(),
    }[ending.kind];
    body = (
      <section className="arena-case arena-ops-case" data-testid="private-wait-ended">
        <h2 className="arena-section-title" ref={headingRef} tabIndex={-1}>
          {title}
        </h2>
        <div className="private-wait__readout" role="status">
          <span className="private-wait__readout-label">
            {ending.kind === 'already_closed' ? 'Already Refunded' : 'Refunded To You'}
          </span>
          <strong className="private-wait__readout-value">{paid}</strong>
          {ending.kind === 'closed' && ending.refundedCount > 1 && (
            <span className="private-wait__readout-note">
              {`${ending.refundedCount} Players Refunded`}
            </span>
          )}
        </div>
        <p className="arena-ops-copy private-wait__copy">{line}</p>
        <div className="arena-switch arena-ops-keys arena-ops-primary">
          <button type="button" onClick={onBackToLobby}>
            Back To Lobby
          </button>
        </div>
      </section>
    );
  } else if (step === 'confirm') {
    const friendsSeated = Math.max(0, players.length - 1);
    body = (
      <section className="arena-case arena-ops-case" data-testid="private-wait-confirm">
        <h2 className="arena-section-title" ref={headingRef} tabIndex={-1}>
          {isCreator ? 'Close This Match?' : 'Leave Your Seat?'}
        </h2>
        <div className="private-wait__readout">
          <span className="private-wait__readout-label">Comes Back To You</span>
          <strong className="private-wait__readout-value">{paid}</strong>
          <span className="private-wait__readout-note">Your Full Buy-In</span>
        </div>
        <p className="arena-ops-copy private-wait__copy">
          {!isCreator
            ? 'Your Buy-In Goes Back To Your Wallet. The Match Stays Open, And You Can Sit Down Again While It Has A Seat.'
            : friendsSeated > 0
              ? `${friendsSeated === 1 ? 'The Friend Already Seated Gets' : `The ${friendsSeated} Friends Already Seated Get`} Their Buy-In Back Too. The Match Closes For Good And The Invite Link Stops Working.`
              : 'The Match Closes For Good And The Invite Link Stops Working.'}
        </p>
        {refusal && (
          <p className="private-wait__refusal" role="alert">
            {refusal.text}
          </p>
        )}
        <div className="arena-switch arena-ops-keys">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setRefusal(null);
              onStep('waiting');
            }}
          >
            Keep Waiting
          </button>
          {(!refusal || refusal.canRetry) && (
            <button
              type="button"
              className="private-wait__lit"
              disabled={busy}
              aria-busy={busy || undefined}
              onClick={() => void endSeat()}
            >
              {busy
                ? isCreator
                  ? 'Closing...'
                  : 'Leaving...'
                : refusal
                  ? 'Try Again'
                  : isCreator
                    ? 'Close And Refund'
                    : 'Leave And Refund'}
            </button>
          )}
        </div>
      </section>
    );
  } else {
    body = (
      <>
        <section className="arena-case arena-ops-case" data-testid="private-wait-status">
          <h2 className="arena-section-title" ref={headingRef} tabIndex={-1}>
            <span role="status">
              {full
                ? 'Every Seat Is Taken'
                : isCreator
                  ? `Waiting For ${open} ${open === 1 ? 'Friend' : 'Friends'}`
                  : `Waiting For ${open} More ${open === 1 ? 'Player' : 'Players'}`}
            </span>
            <small>{`${players.length} Of ${seats} Seated`}</small>
          </h2>

          {!online && (
            <p className="private-wait__notice" role="status">
              You Are Offline. Your Seat Is Still Held, And This Page Catches Up When You Reconnect.
            </p>
          )}

          <div className="private-wait__readout" data-testid="private-wait-refund">
            {full ? (
              <>
                <span className="private-wait__readout-label">All Players Are Here</span>
                <strong className="private-wait__readout-value">Starting Now</strong>
              </>
            ) : left === null ? (
              <>
                <span className="private-wait__readout-label">Your Buy-In</span>
                <strong className="private-wait__readout-value">{paid}</strong>
              </>
            ) : (
              <>
                <span className="private-wait__readout-label">
                  {left > 0 ? 'Automatic Refund In' : 'Automatic Refund'}
                </span>
                <strong
                  className="private-wait__readout-value"
                  role="timer"
                  data-testid="private-wait-countdown"
                >
                  {left > 0 ? formatRefundCountdown(left) : 'Due Now'}
                </strong>
                <span className="private-wait__readout-note">
                  {`${paid} Back To You At About ${instantLabel(refundAtMs ?? now)}`}
                </span>
              </>
            )}
          </div>

          {!full && paused && (
            <p className="private-wait__notice" role="status">
              Maintenance Break: Refunds And Closing Are Paused Until It Ends. Your Seat And Buy-In
              Are Safe.
            </p>
          )}

          <p className="arena-ops-copy private-wait__copy">
            {full
              ? 'The Cards Are Dealt In A Moment. Stay On This Table.'
              : left === null
                ? promiseStatus === 'loading'
                  ? 'Reading The Refund Time...'
                  : isCreator
                    ? 'The Automatic Refund Time Is Not Available Right Now. You Can Close The Match And Get Your Buy-In Back Yourself.'
                    : 'The Automatic Refund Time Is Not Available Right Now. You Can Leave Your Seat And Get Your Buy-In Back Yourself.'
                : promise?.refundBasis === 'nightly_close'
                  ? isSpin
                    ? `If The Match Has Not Started When The Nightly Close Begins, It Closes And Refunds Every Seated Player. The Server Checks Every ${checkWord}.`
                    : `A Private Heads-Up Has No Other Time Limit. If It Has Not Started When The Nightly Close Begins, It Closes And Refunds Every Seated Player. The Server Checks Every ${checkWord}.`
                  : `If The Seats Do Not Fill, Every Seated Player Is Refunded. The Server Checks Every ${checkWord}, So It Can Arrive Up To About ${checkWord} After The Clock Runs Out.`}
          </p>
          {!full && promiseStatus === 'error' && (
            <div className="arena-switch arena-ops-keys">
              <button type="button" onClick={onRetryPromise}>
                Check The Refund Time Again
              </button>
            </div>
          )}

          <ul className="private-wait__seats" aria-label="Seats">
            {players.map((player) => (
              <li key={player.id} className="arena-ledger-row private-wait__seat">
                <img
                  className="private-wait__face"
                  src={getAvatarWithFallback(
                    player.avatar ?? undefined,
                    player.id,
                    player.name,
                    44
                  )}
                  alt=""
                  onError={handleAvatarImageError}
                />
                <span className="private-wait__name">
                  {player.id === heroId ? 'You' : player.name}
                </span>
                <span className="private-wait__seat-state" data-tone="live">
                  Seated
                </span>
              </li>
            ))}
            {Array.from({ length: open }, (_, i) => (
              <li key={`open-${i}`} className="arena-ledger-row private-wait__seat">
                <span className="private-wait__face private-wait__face--open" aria-hidden="true" />
                <span className="private-wait__name">Open Seat</span>
                <span className="private-wait__seat-state">Invite Only</span>
              </li>
            ))}
          </ul>
        </section>

        {isCreator && !full && (
          <section className="arena-case arena-ops-case" data-testid="private-wait-invite">
            <h2 className="arena-section-title">
              Bring Your Friends
              <small>Invite Link Only</small>
            </h2>
            <div className="arena-switch arena-ops-keys arena-ops-primary">
              <button type="button" onClick={() => void share()}>
                {copied ? 'Link Copied' : shareButtonLabel()}
              </button>
              {hasShareSheet() && (
                <button type="button" onClick={() => void copy()}>
                  Copy Link
                </button>
              )}
              <button
                type="button"
                aria-expanded={pickerOpen}
                onClick={() => setPickerOpen((v) => !v)}
              >
                {pickerOpen ? 'Hide Friends' : 'Invite Friends'}
              </button>
              <button
                type="button"
                disabled={remind.kind !== 'ready' || reminding}
                aria-busy={reminding || undefined}
                onClick={() => void sendReminders()}
              >
                {reminding
                  ? 'Reminding...'
                  : remind.kind === 'wait'
                    ? `Remind In ${formatRefundCountdown(remind.readyAtMs - now)}`
                    : remind.kind === 'spent'
                      ? 'All Reminders Sent'
                      : 'Remind Friends'}
              </button>
            </div>
            <p className="arena-ops-live" role="status">
              {remindNote ??
                (remind.kind === 'nobody'
                  ? 'Invite Friends Here First, Then Remind Them With One Tap.'
                  : 'One Reminder Every 5 Minutes, Up To 3 For Each Friend.')}
            </p>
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
          </section>
        )}

        {!full && (
          <section className="arena-case arena-ops-case" data-testid="private-wait-exit">
            <h2 className="arena-section-title">
              {isCreator ? 'Changed Your Mind?' : 'Need To Go?'}
              <small>{`${paid} Back`}</small>
            </h2>
            <div className="arena-switch arena-ops-keys">
              <button type="button" onClick={() => onStep('confirm')}>
                {isCreator ? 'Close And Refund' : 'Leave And Refund'}
              </button>
            </div>
          </section>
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
          <div className="arena-switch private-wait__top">
            <button type="button" onClick={onSeeTable}>
              See The Table
            </button>
          </div>
        )}
        <ArenaWorkspaceHeader
          area="dashboard"
          title={matchName}
          context={eventName}
          subtitle={
            ending && ending.kind !== 'left'
              ? 'This Match Is Over'
              : isCreator
                ? 'Only Friends With Your Link Can Join'
                : `Hosted By ${inviterName ?? 'Your Friend'}`
          }
          helpTitle={matchName}
          summary="Your Seat Is Bought And The Other Seats Are Held For Invited Friends. The Game Starts By Itself When Every Seat Is Taken. If It Never Fills, The Server Refunds Every Seated Player."
          emblem={
            <img
              className="private-wait__emblem"
              src={isSpin ? spinEmblem : headsUpEmblem}
              alt=""
            />
          }
        />
        {body}
      </div>
    </div>
  );
}

export default PrivateMatchWaitScreen;
