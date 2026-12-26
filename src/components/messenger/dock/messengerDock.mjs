// UI state contains conversation IDs only. Every restored/event-driven ID is
// resolved through the authenticated workspace API before content is mounted.
export const DOCK_STORAGE_PREFIX = 'sp-messenger-dock-v1:';
export const DOCK_MAX_CHATS = 8;
export const OFFICIAL_MESSENGER_IDS = Object.freeze([
  '2d1cd6c3-5700-4af9-a271-d4863fdab20d', // Smarter.Poker Official (@smarterpoker)
  '7f5b582a-b07e-40c6-81cc-35fbfd74b885', // Smarter.Poker Support
]);
const OFFICIAL_MESSENGER_ID_SET = new Set(OFFICIAL_MESSENGER_IDS);
const OFFICIAL_MESSENGER_USERNAMES = new Set(['smarterpoker', 'smarterpokerofficial']);
export const dockId = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
export function isOfficialMessengerAccount(target) {
  if (!target || typeof target !== 'object') return false;
  if (target.is_group || target.isAccounting) return false;
  const peer = target.otherUser && typeof target.otherUser === 'object' ? target.otherUser : target;
  if (peer.is_club_identity) return false;
  const peerId = typeof peer.id === 'string' ? peer.id.trim().toLowerCase() : '';
  if (peerId && OFFICIAL_MESSENGER_ID_SET.has(peerId)) return true;
  for (const candidate of [peer.username, peer.alias, target.pokerAlias]) {
    if (typeof candidate !== 'string') continue;
    const normalized = candidate.trim().replace(/^@/, '').toLowerCase();
    if (normalized && OFFICIAL_MESSENGER_USERNAMES.has(normalized)) return true;
  }
  return false;
}
export const dockName = conversation => conversation?.title || conversation?.otherUser?.display_name || conversation?.otherUser?.full_name || conversation?.otherUser?.username || 'Conversation';
// Only the verified viewer may render the staff field. Keep the public
// dockName for notifications, call controls and message previews.
export function dockAccount(conversation, viewerId, fallback = dockName(conversation)) {
  if (!conversation || conversation.is_group || conversation.isAccounting || conversation.otherUser?.is_club_identity) {
    return { name: fallback, alias: null };
  }
  const staff = conversation.staffName;
  const name = viewerId && staff?.viewerId === viewerId ? staff.realName : fallback;
  const alias = conversation.pokerAlias?.replace(/^@/, '');
  const distinct = alias && alias.toLowerCase() !== name.replace(/^@/, '').toLowerCase();
  const label = { name, alias: distinct ? '@' + alias : null };
  // A link is only an entry point. Both destination screens verify access
  // independently. Never reuse a previous viewer's or peer's routing hint.
  // Platform service identities (Smarter.Poker Official / Support) are never
  // club player cashier targets.
  const playerId = conversation.otherUser?.id;
  if (!isOfficialMessengerAccount(conversation) && alias && viewerId &&
      conversation.kingsManager?.viewerId === viewerId &&
      dockId(playerId) && conversation.kingsManager.playerId === playerId) {
    return { ...label, adminPath: '/hub/club-arena/clubs/kings-club/members/' + playerId };
  }
  return label;
}
// View Profile is keyed by the public username. A legacy alias alone
// can belong to a different account and must never become a destination.
export function dockProfilePath(conversation) {
  const peer = conversation?.otherUser;
  const username = peer?.username?.trim();
  if (!username || conversation.is_group || conversation.isAccounting || peer.is_club_identity ||
      username !== conversation.pokerAlias || username.length > 64 ||
      username === '.' || username === '..' || /[\u0000-\u001f\u007f/?#\\]/u.test(username)) return null;
  return '/hub/user/' + encodeURIComponent(username);
}
export function dockAccountLabel(conversation, viewerId, fallback) {
  const { name, alias } = dockAccount(conversation, viewerId, fallback);
  return alias ? `${name} ${alias}` : name;
}
export const isDockResolutionCurrent = (incoming, expected, current) => !incoming || expected === current;
// Notices are ephemeral, authorized conversation projections, never restored
// from storage. Dismissal changes presentation only, not the read watermark.
export function updateDockPreviews(previews, action) {
  if (action.type === 'clear') return [];
  if (action.type === 'dismiss') return previews.filter((row) => row.id !== action.id);
  if (action.type !== 'receive' || !dockId(action.conversation?.id)) return previews;
  return [
    ...previews.filter((row) => row.id !== action.conversation.id),
    action.conversation,
  ].slice(-3);
}
export function dockHasSurface(chats, previews, inbox = false) {
  return !!(chats.length || previews.length || inbox);
}
export function dockPreviewLayout(viewHeight, bottom, hasWindow) {
  const clearance = Math.min(bottom + (hasWindow ? 128 : 0), Math.max(bottom, viewHeight - 184));
  // Leave one scrollable notification row above the white notice stack.
  return { bottom: clearance, maxHeight: Math.max(60, viewHeight - clearance - 84) };
}
export function dockCapacity(width) { return width < 768 ? 1 : Math.max(1, Math.min(3, Math.floor((width - 88) / 350))); }
export function restoreDock(raw) {
    try {
        const rows = JSON.parse(raw);
        if (!Array.isArray(rows)) return [];
        return [...new Map(rows.filter(row => dockId(row?.id)).map(row => [row.id, { id: row.id, minimized: row.minimized === true }])).values()].slice(-DOCK_MAX_CHATS);
    } catch { return []; }
}
export function updateDock(chats, action) {
    if (action.type === 'read') return chats.map(chat => chat.id === action.id ? { ...chat, unread: false } : chat);
    if (action.type === 'close') return chats.filter(chat => chat.id !== action.id);
    if (action.type === 'minimize') return chats.map(chat => chat.id === action.id ? { ...chat, minimized: true } : chat);
    if (action.type === 'refresh') return chats.map(chat => chat.id === action.conversation.id ? { ...chat, conversation: action.conversation, unread: action.conversation.unreadCount === 0 ? false : chat.unread } : chat);
    if (action.type !== 'open' || !dockId(action.conversation?.id)) return chats;
    const previous = chats.find(chat => chat.id === action.conversation.id);
    // A new message in a deliberately minimized chat highlights its bubble;
    // it never repeatedly reopens it or takes focus from the current composer.
    if (previous && action.incoming) return chats.map(chat => chat === previous ? { ...chat, conversation: action.conversation, unread: true } : chat);
    let rows = chats.filter(chat => chat.id !== action.conversation.id);
    rows.push({ id: action.conversation.id, conversation: action.conversation, minimized: action.minimized === true, unread: !!action.incoming });
    if (rows.length > DOCK_MAX_CHATS) {
        const oldestMinimized = rows.findIndex(chat => chat.minimized);
        rows.splice(oldestMinimized < 0 ? 0 : oldestMinimized, 1);
    }
    return rows;
}
export function dockLayout(chats, viewport, inbox = false) {
    const capacity = dockCapacity(viewport.width);
    const expanded = chats.filter(chat => !chat.minimized).slice(-capacity);
    const bubbles = chats.filter(chat => !expanded.includes(chat));
    const mobile = viewport.width < 768;
    const panelHeight = Math.max(120, Math.min(mobile ? 680 : 500, viewport.height - (viewport.clearance ?? 76) - 24));
    return { expanded, bubbles, mobile, panelHeight,
        width: expanded.length || inbox ? Math.min(viewport.width - (mobile ? 16 : 24), mobile ? viewport.width - 16 : (inbox ? 350 : expanded.length * 350) + 68) : 64,
        height: expanded.length || inbox ? panelHeight : Math.min(400, 64 + bubbles.length * 54),
    };
}

// Arena allows five transient notifications. Reserve a bounded stack above the
// composer (100px textarea + 16px padding + 12px clearance); a nearly
// full-height mobile chat cannot push the notification stack offscreen.
export function dockNotificationLayout(viewHeight, bottom, dockHeight) {
    const clearance = Math.min(bottom + dockHeight + 12, Math.max(bottom + 128, viewHeight - 400));
    return { bottom: clearance, maxHeight: Math.max(60, viewHeight - clearance - 12) };
}

// A BACKGROUND REFRESH NEVER PRINTS THE BROWSER'S OWN ERROR OVER THE PAGE
// (2026-11-18). "signal timed out" appeared in red above the chat button on
// the poker table: it is the browser's text for a request that passed the
// dock's 30 second ceiling, written straight to the screen by a refresh
// nobody asked for. A message the Messenger API wrote itself is already
// meant for a person and is kept; transport failures are said plainly.
export function dockFailureText(failure) {
    const name = String(failure?.name || '');
    const text = String(failure?.message || '');
    if (name === 'TimeoutError' || name === 'AbortError' || /timed out|aborted/i.test(text)) return 'Messages Are Taking Too Long. Try Again';
    if (!text || /failed to fetch|load failed|networkerror|network request failed/i.test(text)) return 'Messages Are Unavailable. Check Your Connection';
    return text;
}
