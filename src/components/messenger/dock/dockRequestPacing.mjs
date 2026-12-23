// How often the floating dock READS the inbox and a conversation and SAVES a
// read receipt when nobody asked it to: in answer to a realtime row, a notice
// from another tab, a return to the tab, or its own earlier request.
// One place for every such number (tests/client-request-pace.law.test.ts).
//
// SERVER-SIDE COUNTERPART. This dock has no messenger API of its own. It calls
// World Hub's routes, and World Hub counts them per session, per minute
// (src/lib/apiRateLimit.js in the World Hub repository, read 2026-12-20):
//
//   /api/messenger/get-conversations   LIMITS.read    120 a minute
//   /api/messenger/get-messages        LIMITS.read    120 a minute
//   /api/messenger/mark-read           LIMITS.write    30 a minute
//
// The counters are per route and per session, so every open chat, the inbox,
// and World Hub's own messenger running in a "+" tab of the same session all
// draw on the same three numbers.
//
// Until 2026-12-20 the dock answered EVERY incoming message with four inbox
// reads (one to resolve the conversation, one for the list, one after its own
// read receipt, and one more on hearing its own "unread changed" notice), one
// messages read and one read receipt. A conversation receiving 30 messages a
// minute therefore asked for 120 inbox reads and 30 read receipts: exactly the
// caps, before the person did anything. The refusal showed as "Too many
// requests" in the inbox and the chat, and the refused read receipt was sent
// again 0.8 s and 2.5 s later, inside the minute that had refused it.
//
// Each budget below is HALF the route's cap or less. The other half is for
// what a person does themselves (opening a chat, paging back, Retry) and for
// World Hub's own messenger in the same session. Raising a budget past half
// its cap needs the World Hub cap raised first.

export const WORLD_HUB_READS_PER_MINUTE = 120;
export const WORLD_HUB_WRITES_PER_MINUTE = 30;

// Inbox: the list and the per-conversation resolve share one budget, because
// they share one route.
export const DOCK_INBOX_READS_PER_MINUTE = 40;
// One list read (and one resolve per conversation) per this long; whatever
// arrives in between is answered once, at the end.
export const DOCK_INBOX_REREAD_DELAY_MS = 3000;

// Messages of open chats, all chats together.
export const DOCK_MESSAGE_READS_PER_MINUTE = 60;
// A burst of rows for one change (an INSERT and its UPDATE) is read once.
export const DOCK_MESSAGE_REREAD_LEAD_MS = 50;
// One re-read per open chat per this long while messages keep arriving.
export const DOCK_MESSAGE_REREAD_DELAY_MS = 1500;

// Read receipts, all chats together. The receipt is "read through message X",
// so one receipt covers every message before it: saving the newest position
// once per delay loses nothing.
export const DOCK_READ_SAVES_PER_MINUTE = 15;
export const DOCK_READ_SAVE_DELAY_MS = 4000;

// The dock hears its own "unread changed" notice (broadcastDock.mjs opens a
// fresh channel object for every send). A notice arriving this soon after the
// dock announced its own read is that echo, and is not answered.
export const OWN_READ_NOTICE_WINDOW_MS = 2000;

export const UNREAD_SYNC_CHANNEL = 'smarter_poker_unread_sync';
export const UNREAD_SYNC_MESSAGE = 'refresh_unread';

// Signed sources for photos, videos and voice notes (dockPrivateMedia.mjs).
// 50 messages a page (get-messages above) in up to 3 expanded chats
// (dockCapacity) is 150 attachments when every message is a photo. A source is
// asked for once its place is near the visible part of the chat, once for all
// who show it, and again only when a link that ended is needed: nothing is
// renewed on a timer, so an idle chat asks for nothing.
export const DOCK_ATTACHMENTS_AT_MOST = 50 * 3;
//
// Sent since 2026-12-12: signed by Supabase Storage itself, not a World Hub
// route, so no World Hub counter applies. One start per attachment a minute.
export const DOCK_PRIVATE_SOURCES_PER_MINUTE = DOCK_ATTACHMENTS_AT_MOST;
//
// Sent earlier: World Hub's /api/messenger/attachment-url, LIMITS.read, 120 a
// minute per session, its own counter (read 2026-12-21). The dock takes half;
// the other half is for World Hub's messenger in the same session. Scrolled
// from end to end in one minute, three chats of 50 earlier photos show 60 in
// the first minute, 120 in the second and all 150 in the third, and the route
// is never asked for more than 60 of its 120.
export const DOCK_EARLIER_SOURCES_PER_MINUTE = WORLD_HUB_READS_PER_MINUTE / 2;
