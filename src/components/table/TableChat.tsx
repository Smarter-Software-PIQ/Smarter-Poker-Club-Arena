/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  TABLE CHAT — In-Game Chat Component
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Premium table chat featuring:
 * - Message history with auto-scroll
 * - Player mentions with highlighting
 * - Emoji support
 * - System messages (joins, wins, etc.)
 */

import React, { useState, useRef, useEffect, useLayoutEffect, useCallback, useMemo } from 'react';
import { subscribeMediaQuery } from '../../lib/desktopTableFit';
import './TableChat.css';
import { handleAvatarImageError, getAvatarWithFallback } from '../../utils/avatarGenerator';
import { useButtonImage } from '../../hooks/useButtonImage';
import QuickChatPresets from './QuickChatPresets';
/**
 * The microphone. Voice chat is a separate agent's component with a fixed
 * contract - `<VoiceControls tableId={...} userId={...} />` - and it is
 * entirely self-contained: its own stylesheet, its own hook, its own
 * push-to-talk button and speaking roster. This file only gives it a slot in
 * the header, to the LEFT of the close X.
 *
 * The import is static because the file EXISTS: a stub that renders nothing
 * was written at that exact path (VoiceControls.tsx) so the sheet could ship
 * before voice did. The voice agent overwrites it wholesale. A lazy/optional
 * import would only convert a compile error into a silent blank at runtime,
 * which is the harder failure to notice.
 */
import VoiceControls from './VoiceControls';

/**
 * ChatBubbleIcon renders the custom chat bubbles image provided by Dan.
 * The image has a dark background that blends naturally with the dark button.
 */
function ChatBubbleIcon() {
  const chatIcon = useButtonImage('icon-chat');

  return <img src={chatIcon} className="chat-collapsed__icon-img" alt="" draggable={false} />;
}

// ═══════════════════════════════════════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════════════════════════════════════

export type ChatMessageType = 'PLAYER' | 'SYSTEM' | 'DEALER' | 'EMOJI';

/**
 * How long the compose box refuses a second send.
 *
 * Must stay >= `RATE_LIMIT_MS` in `useTableChat`. That one is the real limit
 * (it guards the database write); this one exists so the refusal happens while
 * the player's text is still in the box. If this drops below it, messages
 * silently disappear again.
 */
export const SEND_COOLDOWN_MS = 1000;

export interface ChatMessage {
  id: string;
  type: ChatMessageType;
  playerId?: string;
  playerName?: string;
  playerAvatar?: string;
  content: string;
  timestamp: Date;
  isHighlighted?: boolean;
  /**
   * The insert into `table_chat` was refused.
   *
   * Before 2026-08-25 a failed send was handled by filtering the optimistic
   * message out of the list. The player typed a line, watched it appear, and
   * watched it disappear with no explanation and nothing in the UI to say why.
   * That is a failed write rendered as an empty success state, which is exactly
   * what the house rules forbid one layer up in the query code.
   *
   * `club_chat` already had the right treatment for this and table chat did not;
   * this is that treatment.
   */
  isFailed?: boolean;
}

export interface TableChatProps {
  messages: ChatMessage[];
  onSendMessage: (message: string) => void;
  onOpenReactions?: () => void;
  myPlayerId?: string;
  /**
   * The table this chat belongs to.
   *
   * It was marked `@deprecated - accepted and never read` until 2026-08-27,
   * and the note asked TablePage to stop passing it. It is read again now, and
   * for a reason that is not chat's: the microphone in the sheet header is a
   * voice ROOM, and a voice room is per table. `VoiceControls` needs the id and
   * this is the only prop that carries it. Do not remove it from the call site.
   *
   * Text messaging still does not use it - the subscription, the insert and the
   * per-table filtering all live in `useTableChat`.
   */
  tableId?: string;
  isCollapsed?: boolean;
  onToggleCollapse?: () => void;
  maxMessages?: number;
  isDisabled?: boolean;
  placeholder?: string;
  isMuted?: boolean;
  onUnmute?: () => void;
  unreadCount?: number;
  /** Suppresses widescreen right-wing docking (e.g. inside tiled multi-table grid panes). */
  disableDesktopDock?: boolean;
  /** Optional 1-click right-wing switcher to Hand History when docked on desktop. */
  onSwitchToHands?: () => void;
}

// ═══════════════════════════════════════════════════════════════════════════════
// UTILITIES
// ═══════════════════════════════════════════════════════════════════════════════

function formatTime(date: Date): string {
  return date.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

// ═══════════════════════════════════════════════════════════════════════════════
// SUB-COMPONENTS
// ═══════════════════════════════════════════════════════════════════════════════

interface MessageRowProps {
  message: ChatMessage;
  isOwnMessage: boolean;
  isNew?: boolean;
}

function MessageRow({ message, isOwnMessage, isNew = false }: MessageRowProps) {
  if (message.type === 'SYSTEM') {
    return (
      <div className="chat-message chat-message--system">
        <span className="chat-message__system-text">{message.content}</span>
      </div>
    );
  }

  if (message.type === 'DEALER') {
    return (
      <div className="chat-message chat-message--dealer">
        <span className="chat-message__dealer-icon">♠</span>
        <span className="chat-message__dealer-text">{message.content}</span>
      </div>
    );
  }

  if (message.type === 'EMOJI') {
    return (
      <div
        className={`chat-message chat-message--emoji ${isOwnMessage ? 'chat-message--own' : ''} ${isNew ? 'chat-message--emoji-pop' : ''}`}
      >
        <span className="chat-message__emoji-large">{message.content}</span>
        <span className="chat-message__sender">{message.playerName}</span>
      </div>
    );
  }

  return (
    <div
      className={`chat-message ${isOwnMessage ? 'chat-message--own' : ''} ${message.isHighlighted ? 'chat-message--highlighted' : ''} ${isNew ? 'chat-message--slide-in' : ''} ${message.isFailed ? 'chat-message--failed' : ''}`}
    >
      {!isOwnMessage && (
        <div className="chat-message__avatar">
          <img
            loading="lazy"
            decoding="async"
            src={getAvatarWithFallback(
              message.playerAvatar,
              message.playerId || message.playerName || 'player',
              message.playerName || '?',
              32
            )}
            alt="Player Avatar"
            onError={handleAvatarImageError}
          />
        </div>
      )}
      <div className="chat-message__bubble">
        {!isOwnMessage && <span className="chat-message__name">{message.playerName}</span>}
        <span className="chat-message__content">{message.content}</span>
        {/* The one thing the player needs to know, in the place they are already
            looking. `role="status"` because it is an outcome, not decoration:
            the whole point is that a failed send is no longer silent. */}
        {message.isFailed && (
          <span className="chat-message__failed" role="status">
            Not Sent
          </span>
        )}
        <span className="chat-message__time">{formatTime(message.timestamp)}</span>
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// MAIN COMPONENT
// ═══════════════════════════════════════════════════════════════════════════════

function TableChatImpl({
  messages,
  onSendMessage,
  onOpenReactions,
  myPlayerId,
  tableId,
  isCollapsed = false,
  onToggleCollapse,
  maxMessages = 100,
  isDisabled = false,
  placeholder = 'Type A Message...',
  isMuted = false,
  onUnmute,
  unreadCount = 0,
  disableDesktopDock = false,
  onSwitchToHands,
}: TableChatProps) {
  const [inputValue, setInputValue] = useState('');
  const [newMessageIds, setNewMessageIds] = useState<Set<string>>(new Set());
  const [isScrolledUp, setIsScrolledUp] = useState(false);
  const [isCoolingDown, setIsCoolingDown] = useState(false);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  /* `inputRef` used to live here, attached to the compose box and read by
     nothing. Removed rather than given a job: the only job on offer was
     autofocus on open, and on a phone that pops the software keyboard over a
     live hand the moment somebody glances at chat. */
  const panelRef = useRef<HTMLDivElement>(null);
  const previousMessagesLengthRef = useRef(0);
  const animationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cooldownTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSentRef = useRef<number>(0);

  // Track newly added rows for the entrance animation.
  useEffect(() => {
    if (messages.length > previousMessagesLengthRef.current) {
      const newIds = new Set<string>();
      const newMessages = messages.slice(previousMessagesLengthRef.current);
      newMessages.forEach((msg) => newIds.add(msg.id));
      setNewMessageIds(newIds);

      // Clear previous animation timer if still running
      if (animationTimerRef.current) clearTimeout(animationTimerRef.current);

      // Clear animation after 600ms
      animationTimerRef.current = setTimeout(() => {
        animationTimerRef.current = null;
        setNewMessageIds(new Set());
      }, 600);
    }
    previousMessagesLengthRef.current = messages.length;
    // Only cancel the animation timer on replacement or unmount. Scrolling
    // must not strand the new-message animation class on a row.
  }, [messages]);

  useEffect(
    () => () => {
      if (animationTimerRef.current) {
        clearTimeout(animationTimerRef.current);
        animationTimerRef.current = null;
      }
      if (cooldownTimerRef.current) {
        clearTimeout(cooldownTimerRef.current);
        cooldownTimerRef.current = null;
      }
    },
    []
  );

  // Track scroll position to show/hide scroll-to-bottom FAB
  const handleScroll = useCallback(() => {
    const el = messagesContainerRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setIsScrolledUp(distFromBottom > 60);
  }, []);

  const scrollToBottom = useCallback(() => {
    const log = messagesContainerRef.current;
    if (log) log.scrollTop = log.scrollHeight;
    setIsScrolledUp(false);
  }, []);

  /* Trim messages to max limit before rendering.
     Memoised because this component is a child of TablePage, which re-renders
     on every snapshot, every chip animation and — until the action clock was
     fixed today — thirty times a second for the whole of anybody's turn. A
     hundred-element copy, sort and slice on each of those is work nobody asked
     for, and it also produced a brand-new array identity every time, which is
     what stopped any downstream memo from ever holding. */
  const displayMessages = useMemo(
    () =>
      [...messages]
        .sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime())
        .slice(-maxMessages),
    [messages, maxMessages]
  );

  /**
   * The one send path. The compose box and the quick-chat presets BOTH go
   * through it, so a preset is rate-limited, filtered, bubbled over the seat
   * and marked as failed exactly like a typed line. A preset that took its own
   * route to the database would be a second definition of "send a message".
   *
   * Returns false when the send was REFUSED, which is what lets the preset row
   * tell the difference between "sent" and "swallowed".
   */
  const sendText = useCallback(
    (raw: string): boolean => {
      const text = raw.trim();
      if (!text || isDisabled || isCoolingDown) return false;
      const now = Date.now();
      if (now - lastSentRef.current < SEND_COOLDOWN_MS) return false;
      lastSentRef.current = now;
      setIsCoolingDown(true);
      if (cooldownTimerRef.current) clearTimeout(cooldownTimerRef.current);
      cooldownTimerRef.current = setTimeout(() => {
        cooldownTimerRef.current = null;
        setIsCoolingDown(false);
      }, SEND_COOLDOWN_MS);
      onSendMessage(text);
      return true;
    },
    [isDisabled, isCoolingDown, onSendMessage]
  );

  // Handle send from the compose box
  const handleSend = useCallback(() => {
    if (sendText(inputValue)) setInputValue('');
  }, [inputValue, sendText]);

  // Widescreen desktop (>=1280px x >=600px, matching TableChat.css) docks chat
  // in a non-blocking right wing unless suppressed inside tiled multi-table
  // panes: outside clicks on the live felt must not dismiss it, aria-modal is
  // omitted so table hotkeys stay live, and Escape inside the input blurs back.
  const [viewportDocked, setViewportDocked] = useState(
    () => typeof window !== 'undefined' && window.innerWidth >= 1280 && window.innerHeight >= 600
  );
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const settleTimers = new Set<number>();
    const clearSettleTimers = () => {
      for (const id of settleTimers) window.clearTimeout(id);
      settleTimers.clear();
    };
    const syncDock = () =>
      setViewportDocked(window.innerWidth >= 1280 && window.innerHeight >= 600);
    const syncDockSettled = () => {
      syncDock();
      clearSettleTimers();
      for (const delay of [120, 320]) {
        const id = window.setTimeout(() => {
          settleTimers.delete(id);
          syncDock();
        }, delay);
        settleTimers.add(id);
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') syncDockSettled();
    };
    window.addEventListener('resize', syncDock);
    window.addEventListener('pageshow', syncDockSettled);
    document.addEventListener('fullscreenchange', syncDockSettled);
    document.addEventListener('webkitfullscreenchange', syncDockSettled);
    document.addEventListener('visibilitychange', onVisibility);
    const unsubFsMql = subscribeMediaQuery(
      window.matchMedia?.('(display-mode: fullscreen)'),
      syncDockSettled
    );
    return () => {
      clearSettleTimers();
      window.removeEventListener('resize', syncDock);
      window.removeEventListener('pageshow', syncDockSettled);
      document.removeEventListener('fullscreenchange', syncDockSettled);
      document.removeEventListener('webkitfullscreenchange', syncDockSettled);
      document.removeEventListener('visibilitychange', onVisibility);
      unsubFsMql();
    };
  }, []);
  const isDockedDesktop = !disableDesktopDock && viewportDocked;

  // Handle key press
  const handleKeyPress = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      (e.currentTarget as HTMLElement).blur?.();
    }
  };

  /**
   * Dan 2026-08-23: "THERE IS NO 'X' OFF ONCE ITS OPEN, YOU SHOULD BE ABLE TO
   * CLICK THE X OR CLICK ANYWHERE ELSE ON THE SCREEN TO CLOSE IT."
   *
   * The panel had exactly one control, a "▾" titled "Minimize chat", and no
   * dismissal of any other kind: no X, no outside click, no Escape. On a phone
   * that chevron is a 22px target sitting over a live table, so a player who
   * opened chat mid-hand had to hit it precisely or play the rest of the hand
   * around a 280px box.
   *
   * Both listeners follow TableMenu.tsx (lines 332-353) deliberately — mousedown
   * for outside, keydown for Escape, both attached only while open — so the
   * table has ONE dismissal convention rather than two that drift apart.
   *
   * mousedown, not click: a click fires only after mouseup on the same element,
   * so a press that starts outside and drifts onto the panel would not dismiss.
   * mousedown also beats the action panel's own handlers to the event, which is
   * what makes "tap a bet button while chat is open" close chat and still land
   * the bet on the next tap rather than being swallowed.
   */
  /**
   * ONE close per open cycle.
   *
   * There are now three ways out - the X, the backdrop, Escape - and the
   * backdrop is inside the document `mousedown` listener's definition of
   * "outside the panel" as well as carrying its own handler. One tap on the
   * backdrop therefore reaches `handleClose` twice, and `onToggleCollapse` is a
   * TOGGLE: two calls that each read a stale `isChatCollapsed` happen to
   * cancel out today only because TablePage's handler is not a functional
   * update. That is an accident, not a guarantee, and the failure mode is
   * "chat closes and instantly reopens". The latch makes the second call a
   * no-op; it is released whenever the open state actually changes.
   */
  const closingRef = useRef(false);

  const handleClose = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    onToggleCollapse?.();
  }, [onToggleCollapse]);

  const isOpen = !isCollapsed && !isMuted;

  // useTableChat replaces the oldest row at 50. Opening an existing history
  // and receiving a notice at capacity both leave messages.length unchanged.
  // Scroll only this log, never the table or its horizontal swipe container.
  const latestId = displayMessages[displayMessages.length - 1]?.id;
  useLayoutEffect(() => {
    if (!isOpen) {
      setIsScrolledUp(false);
    } else if (!isScrolledUp) {
      scrollToBottom();
    }
  }, [isOpen, isScrolledUp, latestId, displayMessages.length, scrollToBottom]);

  useEffect(() => {
    closingRef.current = false;
  }, [isOpen]);

  /* Drag-down-to-dismiss, matching HandDetailModal and common/BottomSheet:
     past 100px of downward travel the sheet closes, anything less springs
     back. The transform is applied ONLY while a drag is in flight, so the CSS
     open animation is untouched on every other frame. */
  const [dragY, setDragY] = useState(0);
  const [dragging, setDragging] = useState(false);
  const dragStartY = useRef(0);

  useEffect(() => {
    if (!isOpen) {
      setDragY(0);
      setDragging(false);
    }
  }, [isOpen]);

  const onGrabDown = useCallback((e: React.PointerEvent) => {
    dragStartY.current = e.clientY;
    setDragging(true);
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
  }, []);

  const onGrabMove = useCallback(
    (e: React.PointerEvent) => {
      if (!dragging) return;
      const dy = e.clientY - dragStartY.current;
      setDragY(Math.max(0, dy));
    },
    [dragging]
  );

  const onGrabUp = useCallback(() => {
    setDragging(false);
    if (dragY > 100) handleClose();
    setDragY(0);
  }, [dragY, handleClose]);

  useEffect(() => {
    if (!isOpen || isDockedDesktop) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        handleClose();
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isOpen, isDockedDesktop, handleClose]);

  useEffect(() => {
    if (!isOpen) return;
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const active = document.activeElement as HTMLElement | null;
      if (active && panelRef.current?.contains(active) && active.tagName === 'INPUT') {
        // Inside chat input: blur returns focus to the live table without closing docked chat.
        e.preventDefault();
        active.blur();
        return;
      }
      if (!isDockedDesktop) {
        handleClose();
      }
    };
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [isOpen, isDockedDesktop, handleClose]);

  // When muted, clicking unmutes if an unmute handler is provided rather than
  // toggling isCollapsed on a sheet that stays locked behind !isMuted.
  if (isMuted) {
    return (
      <button
        type="button"
        className="chat-collapsed chat-collapsed--muted"
        onClick={onUnmute ?? onToggleCollapse}
        title={onUnmute ? 'Unmute Table Chat' : 'Chat Is Muted'}
        aria-label={onUnmute ? 'Unmute Table Chat' : 'Chat Is Muted'}
      >
        <span className="chat-collapsed__icon" style={{ opacity: 0.4 }}>
          <ChatBubbleIcon />
        </span>
      </button>
    );
  }

  if (isCollapsed) {
    return (
      <button
        className="chat-collapsed"
        onClick={onToggleCollapse}
        aria-label={
          unreadCount > 0
            ? `Open Table Chat, ${unreadCount.toLocaleString()} Unread`
            : 'Open Table Chat'
        }
      >
        <span className="chat-collapsed__icon">
          <ChatBubbleIcon />
        </span>
        {/* No unread badge (Dan 2026-10-22: "the 1 on top of the chat box
            should just be removed"). What a player says appears on the table
            as a bubble at their seat and stays in the chat history; the
            count is still announced to assistive technology above. */}
      </button>
    );
  }

  /* Only while a drag is in flight. An unconditional inline transform would
     override the CSS slide-up and the sheet would appear without animating. */
  const sheetStyle: React.CSSProperties | undefined = dragY
    ? {
        transform: `translateY(${dragY}px)`,
        transition: dragging ? 'none' : 'transform 0.3s cubic-bezier(0.175, 0.885, 0.32, 1.275)',
      }
    : undefined;

  return (
    <>
      {/* The backdrop. Dan 2026-08-27 asked for the same shape the Previous
          Hand sheet just got: three quarters of the height, so the exposed
          quarter above it is a real target you can tap to dismiss.

          It is also what makes the sheet MODAL - while chat is open the table
          underneath must not take taps, which is the whole reason the sheet is
          allowed above the action panel (see TableChat.css, THE Z-INDEX
          DECISION). `mousedown`, not `click`, to match the document listener
          below and the rest of the table's dismissal convention. */}
      <div
        className={`table-chat-backdrop${disableDesktopDock ? ' table-chat-backdrop--undocked' : ''}`}
        onMouseDown={isDockedDesktop ? undefined : handleClose}
        aria-hidden="true"
      />

      <div
        className={`table-chat${disableDesktopDock ? ' table-chat--undocked' : ''}`}
        ref={panelRef}
        role="dialog"
        aria-modal={isDockedDesktop ? undefined : 'true'}
        aria-label="Table Chat"
        style={sheetStyle}
      >
        {/* Grab handle — the affordance that says "this drags". */}
        <div
          className="table-chat__grab"
          aria-hidden="true"
          onPointerDown={onGrabDown}
          onPointerMove={onGrabMove}
          onPointerUp={onGrabUp}
          onPointerCancel={onGrabUp}
        >
          <span />
        </div>

        {/* Header */}
        <div className="table-chat__header">
          {/* THE MICROPHONE, on the left of the row (Dan 2026-08-27: "there
              should also be a microphone for voice as well"). The slot is a
              flex child that is allowed to grow, so the voice agent's
              push-to-talk button and its speaking roster have somewhere to go
              without the title or the X moving. */}
          <div className="table-chat__voice">
            <VoiceControls tableId={tableId} userId={myPlayerId ?? ''} />
          </div>
          <span className="table-chat__title">Table Chat</span>
          {isDockedDesktop && onSwitchToHands && (
            <button
              type="button"
              className="table-chat__wing-switch"
              onClick={onSwitchToHands}
              aria-label="Switch To Hand History"
            >
              Hands
            </button>
          )}
          {/* The "▾" that used to live here read as MINIMIZE, and Dan's report is
              that there was no way to turn chat off. Same callback, but now it
              says what it does and is a 32px target instead of a 22px chevron.
              &#10005; is the multiplication X GameLobbyPanel's close already uses
              — one X glyph across the app, and no emoji (house rule: emoji break
              the SWC compiler). */}
          <button
            className="table-chat__close"
            onClick={handleClose}
            title="Close Chat"
            aria-label="Close Chat"
          >
            &#10005;
          </button>
        </div>

        {/* Messages */}
        <div className="table-chat__messages" ref={messagesContainerRef} onScroll={handleScroll}>
          {displayMessages.length === 0 ? (
            <div className="table-chat__empty">
              <span>No Messages Yet</span>
              <span>Be The First To Say Hello! </span>
            </div>
          ) : (
            displayMessages.map((msg) => (
              <MessageRow
                key={msg.id}
                message={msg}
                isOwnMessage={msg.playerId === myPlayerId}
                isNew={newMessageIds.has(msg.id)}
              />
            ))
          )}

          {/* Scroll-to-bottom FAB */}
          {isScrolledUp && (
            <button
              className="table-chat__scroll-fab"
              onClick={scrollToBottom}
              title="Jump To Latest"
              aria-label="Jump To Latest Message"
            >
              &#8595;
            </button>
          )}
        </div>

        {/* One-tap phrases. Typing on a phone while a hand is running means the
            software keyboard over the felt and an action clock that does not
            wait; a preset is a single tap. Same send path as the box below. */}
        <QuickChatPresets onSend={sendText} disabled={isDisabled} cooldownMs={SEND_COOLDOWN_MS} />

        {/* Input */}

        <div className="table-chat__input-container">
          {onOpenReactions && !isDisabled && (
            <button
              type="button"
              className="table-chat__emoji-toggle"
              onClick={onOpenReactions}
              aria-label="Table Reactions"
              title="Table Reactions"
            >
              &#9786;
            </button>
          )}
          <input
            type="text"
            className="table-chat__input"
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            onKeyDown={handleKeyPress}
            placeholder={placeholder}
            disabled={isDisabled}
            maxLength={200}
          />
          <button
            className="table-chat__send"
            onClick={handleSend}
            disabled={!inputValue.trim() || isDisabled || isCoolingDown}
            aria-label={isCoolingDown ? 'Sending...' : 'Send Message'}
            aria-busy={isCoolingDown}
            title={isCoolingDown ? 'Sending...' : 'Send'}
          >
            {isCoolingDown ? '...' : String.fromCharCode(10148)}
          </button>
        </div>
      </div>
    </>
  );
}

export const TableChat = React.memo(TableChatImpl);
export default TableChat;
