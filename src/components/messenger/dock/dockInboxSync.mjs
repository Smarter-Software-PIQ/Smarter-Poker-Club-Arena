// When the floating dock re-reads its inbox without being asked.
//
// Every trigger that is not a person's own click goes through here: a new
// message row, a notice from another tab, the dock's own read receipt, a
// return to the tab, a reconnect. The pace is the dock's (dockRequestPacing),
// never the pace of the events, and a refusal that names a wait is waited out.
import { createRequestPacer, retryAfterMs } from '../../../lib/requestPacer.mjs';
import {
  DOCK_INBOX_READS_PER_MINUTE,
  DOCK_INBOX_REREAD_DELAY_MS,
  OWN_READ_NOTICE_WINDOW_MS,
  UNREAD_SYNC_CHANNEL,
  UNREAD_SYNC_MESSAGE,
} from './dockRequestPacing.mjs';

export function createDockInboxSync({
  readInbox,
  resolveIncoming,
  now = () => Date.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
}) {
  const pacer = createRequestPacer({
    maxPerWindow: DOCK_INBOX_READS_PER_MINUTE,
    gapMs: DOCK_INBOX_REREAD_DELAY_MS,
    now,
    setTimer,
    clearTimer,
  });
  let catchUpWanted = false;
  /** Instants at which this dock announced its own read, oldest first. */
  let ownNotices = [];

  const scheduleInbox = () =>
    pacer.schedule('inbox', () => {
      const catchUp = catchUpWanted;
      catchUpWanted = false;
      return readInbox(catchUp);
    });

  return {
    /** Something the inbox shows may have changed. */
    inboxChanged() {
      scheduleInbox();
    },
    /** The dock was away (hidden tab, offline, reconnect): also surface what arrived. */
    catchUp() {
      catchUpWanted = true;
      scheduleInbox();
    },
    /** A message arrived in `conversationId`. */
    incoming(conversationId) {
      pacer.schedule(`resolve:${conversationId}`, () => resolveIncoming(conversationId));
    },
    /** A person's own inbox request (opening a chat) uses a slot of the same route. */
    noteOwnRequest() {
      pacer.note();
    },
    /**
     * Wraps the dock's broadcast: remembers its own "unread changed" notice so
     * the echo is not answered. The read that caused it re-reads the inbox once
     * by itself (inboxChanged), and other tabs still hear the notice.
     */
    broadcast(send) {
      return (name, message) => {
        if (name === UNREAD_SYNC_CHANNEL && message === UNREAD_SYNC_MESSAGE) ownNotices.push(now());
        send(name, message);
      };
    },
    /** A notice heard on the unread channel. Returns whether it was answered. */
    peerNotice(message) {
      if (message !== UNREAD_SYNC_MESSAGE) return false;
      const at = now();
      ownNotices = ownNotices.filter((sent) => at - sent < OWN_READ_NOTICE_WINDOW_MS);
      if (ownNotices.length) {
        ownNotices.shift();
        return false;
      }
      scheduleInbox();
      return true;
    },
    /**
     * World Hub refused an automatic inbox request. Returns true when the
     * refusal is a "too many requests": nothing is shown, nothing is sent
     * inside the refused window, and the inbox is read again after it.
     */
    refused(failure) {
      if (Number(failure?.status) !== 429) return false;
      pacer.pauseFor(retryAfterMs(failure));
      scheduleInbox();
      return true;
    },
    /** The account changed or the dock is gone: nothing waiting is still wanted. */
    clear() {
      catchUpWanted = false;
      ownNotices = [];
      pacer.clear();
    },
    used: () => pacer.used(),
  };
}
