import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
// Portable implementation is byte-identical to the Hub's source, recorded in
// the delivery checkpoint. These tests exercise the native Arena consumer.
import {
  OFFICIAL_MESSENGER_IDS,
  SMARTER_POKER_OFFICIAL_ID,
  SMARTER_POKER_SUPPORT_ID,
  dockAccount,
  dockProfilePath,
  clearReliabilityIncidentClientCache,
  classifyOfficialThreadMessage,
  formatBatchOfficialHandoff,
  formatBugReportHandoff,
  groupOfficialAlertStorms,
  isOfficialBroadcastAccount,
  isOfficialMessengerAccount,
  normalizeOfficialBugBurstPage,
  officialBugReportControls,
  officialConversationPreview,
  parseOfficialBugReport,
  publishReliabilityIncidentTriage,
  readReliabilityIncidentOnce,
  reliabilityIncidentBadge,
  reliabilityIncidentControls,
  resolveBugReportCodeTargets,
  shouldElevateOfficialConversation,
  subscribeReliabilityIncidentUpdates,
  dockCapacity,
  dockLayout,
  updateDock,
  restoreDock,
  updateDockPreviews,
  dockHasSurface,
  dockPreviewLayout,
} from '../../src/components/messenger/dock/messengerDock.mjs';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
describe('native Messenger dock', () => {
  it('links the account username even when the name already shows the alias', () => {
    const dm = { pokerAlias: 'Ace + 5', otherUser: { username: 'Ace + 5' } };
    expect(dockAccount(dm).alias).toBeNull();
    expect(dockProfilePath(dm)).toBe('/hub/user/Ace%20%2B%205');
    for (const overrides of [
      { is_group: true },
      { isAccounting: true },
      { otherUser: { ...dm.otherUser, is_club_identity: true } },
      { otherUser: {} },
      { pokerAlias: 'Stale' },
      { pokerAlias: '..', otherUser: { username: '..' } },
      { pokerAlias: 'a/b', otherUser: { username: 'a/b' } },
    ]) {
      expect(dockProfilePath({ ...dm, ...overrides })).toBeNull();
    }
  });

  it('shows the account in an open DM without copying it to saved chat state', () => {
    const conversation = {
      id: id(1),
      otherUser: { display_name: 'Cody' },
      staffName: { viewerId: id(2), realName: 'Cody Example' },
      pokerAlias: 'RiverAce',
    };
    expect(dockAccount(conversation, id(2))).toEqual({ name: 'Cody Example', alias: '@RiverAce' });
    expect(dockAccount(conversation, id(3))).toEqual({ name: 'Cody', alias: '@RiverAce' });
    expect(dockAccount({ ...conversation, pokerAlias: 'cody' }, id(3)).alias).toBeNull();
    expect(dockAccount({ ...conversation, is_group: true, title: 'Players' })).toEqual({
      name: 'Players',
      alias: null,
    });
    expect(dockAccount({ id: id(2), otherUser: { display_name: 'Sky' } })).toEqual({
      name: 'Sky',
      alias: null,
    });
    expect(restoreDock(JSON.stringify([{ id: id(1), conversation }]))).toEqual([
      { id: id(1), minimized: false },
    ]);
  });
  it('renders nothing idle and requires an explicit notice click to open a chat', () => {
    const chats = [];
    let notices = [];
    expect(dockHasSurface(chats, notices)).toBe(false);
    notices = updateDockPreviews(notices, {
      type: 'receive',
      conversation: { id: id(1), unreadCount: 1 },
    });
    expect(dockHasSurface(chats, notices)).toBe(true);
    expect(chats).toHaveLength(0);
    const unread = notices[0].unreadCount;
    notices = updateDockPreviews(notices, { type: 'dismiss', id: id(1) });
    expect(dockHasSurface(chats, notices)).toBe(false);
    expect(unread).toBe(1);
    const source = readFileSync(
      resolve(process.cwd(), 'src/components/messenger/dock/MessengerDock.jsx'),
      'utf8'
    );
    const incoming = source.slice(
      source.indexOf('if (incoming) {'),
      source.indexOf("previewAction({ type: 'dismiss', id });")
    );
    expect(incoming).toContain("type: 'receive'");
    expect(incoming).not.toContain("type: 'open'");
    expect(source).toContain('Dismiss Message From');
    expect(source).toContain('Open Message From');
  });
  it('bounds and clears notices, with visible close controls above mobile footers', () => {
    let notices = [];
    for (let n = 1; n <= 8; n++)
      notices = updateDockPreviews(notices, { type: 'receive', conversation: { id: id(n) } });
    expect(notices).toHaveLength(3);
    expect(notices.at(-1).id).toBe(id(8));
    expect(updateDockPreviews(notices, { type: 'clear' })).toEqual([]);
    const layout = dockPreviewLayout(568, 76, true);
    expect(layout.bottom + layout.maxHeight).toBeLessThanOrEqual(556);
  });
  it('opens one window per conversation and preserves explicit minimization', () => {
    const conversation = { id: id(1), title: 'Player' };
    let rows = updateDock([], { type: 'open', conversation, incoming: true });
    rows = updateDock(rows, { type: 'minimize', id: id(1) });
    rows = updateDock(rows, { type: 'open', conversation, incoming: true });
    expect(rows).toHaveLength(1);
    expect(rows[0].minimized).toBe(true);
    expect(rows[0].unread).toBe(true);
  });
  it('uses one phone conversation and bounded desktop windows', () => {
    expect(dockCapacity(375)).toBe(1);
    expect(dockCapacity(1440)).toBe(3);
    const chats = [1, 2, 3].reduce(
      (rows, n) => updateDock(rows, { type: 'open', conversation: { id: id(n) } }),
      []
    );
    for (const width of [320, 375, 390, 768, 1440]) {
      const layout = dockLayout(chats, { width, height: 844 });
      expect(layout.width).toBeLessThanOrEqual(width - 16);
      expect(layout.expanded.length).toBeLessThanOrEqual(dockCapacity(width));
    }
  });
  it('restores only UUID window identities without conversation content', () => {
    expect(restoreDock('broken')).toEqual([]);
    expect(restoreDock(JSON.stringify([{ id: id(1), secret: 'content' }]))).toEqual([
      { id: id(1), minimized: false },
    ]);
  });
  it('mounts once with no iframe bridge and uses the established authenticated APIs', () => {
    const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');
    const root = read('src/components/messenger/dock/MessengerDock.jsx'),
      panel = read('src/components/messenger/dock/MessengerChat.jsx');
    expect(root + panel).not.toMatch(/<iframe|postMessage|setInterval|autoFocus/);
    expect(panel).toContain('performMessengerSend');
    expect(panel).toContain('visibleMessageBoundary');
    expect(read('src/App.tsx')).toContain('<MessengerDockHost />');
    expect(read('src/components/messenger/MessengerDockHost.tsx')).toContain('OPEN_HUB_TAB');
  });
  it('renders uploaded images and videos uncropped with a 1px thin frame and zero thick bubble padding', () => {
    const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');
    const panel = read('src/components/messenger/dock/MessengerChat.jsx');
    const viewer = read('src/components/messenger/dock/DockMediaViewer.jsx');
    const css = read('src/components/messenger/dock/MessengerDock.css');
    expect(panel).toContain('dock-media-bubble');
    expect(panel).toContain('dock-media-fallback');
    expect(panel).toContain('dock-reply-quote');
    expect(panel).toContain('formatReplyQuote');
    expect(panel).toContain('resolveUploadMedia');
    expect(panel).toContain('videoPreviewUrl');
    expect(panel).toContain('mediaThumbnailUrl');
    expect(panel).toContain('width = 800');
    expect(panel).toContain('encodeMessageMedia');
    expect(panel).toContain('extractMediaDimensions');
    expect(panel).toContain('DockMediaViewer');
    expect(panel).toContain('persistReadWithRetry');
    expect(panel).toContain('dockFailureText(failure)');
    expect(panel).not.toContain('setError(failure.message)');
    expect(panel).toContain('dock-media-preview');
    expect(panel).toContain('dock-upload-progress');
    expect(panel).toContain('onPaste={handlePaste}');
    expect(panel).toContain('readDockVideoDimensions');
    expect(panel).toContain('!event.currentTarget.contains(event.relatedTarget)');
    const sendSection = panel.slice(
      panel.indexOf('const sendPendingMedia'),
      panel.indexOf('const upload =')
    );
    expect(sendSection.indexOf('await uploadDockFileWithProgress(')).toBeLessThan(
      sendSection.indexOf('clearPendingMedia()')
    );
    expect(viewer).toContain('closedby');
    expect(viewer).toContain('showModal');
    expect(viewer).toContain('Unable To Load Photo');
    expect(css).toMatch(
      /\.dock-message-bubble\.dock-media-bubble[\s\S]*padding:\s*0;[\s\S]*border:\s*1px solid/
    );
    expect(css).toMatch(
      /\.dock-media-bubble img,[\s\S]*margin:\s*0 auto;[\s\S]*object-fit:\s*contain;/
    );
    expect(css).toContain('dialog.dock-media-viewer::backdrop');
  });
});

it('routes a managed alias only for the verified viewer and matching account', () => {
  const dm = {
    pokerAlias: 'Ace',
    otherUser: { id: id(4), username: 'Ace' },
  };
  const at = (row: object, viewer = id(1), club: object | null = chosen) =>
    dockAccount(row, viewer, undefined, club);
  const chosen = { viewerId: id(1), playerId: id(4), clubId: id(21) };
  expect(at(dm)).toHaveProperty('adminPath', `/hub/club-arena/clubs/${id(21)}/members/${id(4)}`);
  expect(at(dm, id(1), { ...chosen, clubId: id(22) }).adminPath).toContain(id(22));
  expect(at(dm, id(1), null)).not.toHaveProperty('adminPath');
  expect(at(dm, id(2))).not.toHaveProperty('adminPath');
  expect(at({ ...dm, is_group: true })).not.toHaveProperty('adminPath');
  expect(at({ ...dm, otherUser: { id: id(5) } })).not.toHaveProperty('adminPath');
  // World Hub's old flag for one club opens nothing.
  const flagged = { ...dm, kingsManager: { viewerId: id(1), playerId: id(4) } };
  expect(at(flagged, id(1), null)).not.toHaveProperty('adminPath');
});

it('excludes official Smarter.Poker platform accounts from Kings Club admin paths and relationship clutter, and guards mobile dock scrolling', () => {
  expect(OFFICIAL_MESSENGER_IDS).toContain('2d1cd6c3-5700-4af9-a271-d4863fdab20d');
  expect(OFFICIAL_MESSENGER_IDS).toContain('7f5b582a-b07e-40c6-81cc-35fbfd74b885');

  for (const officialId of OFFICIAL_MESSENGER_IDS) {
    const officialDm = {
      id: id(90),
      pokerAlias: 'smarterpoker',
      otherUser: {
        id: officialId,
        username: 'smarterpoker',
        display_name: 'Smarter.Poker Official',
      },
    };
    expect(isOfficialMessengerAccount(officialDm)).toBe(true);
    const chosen = { viewerId: id(1), playerId: officialId, clubId: id(21) };
    expect(dockAccount(officialDm, id(1), undefined, chosen)).not.toHaveProperty('adminPath');
  }

  expect(
    isOfficialMessengerAccount({
      id: id(91),
      pokerAlias: 'RiverShark',
      otherUser: { id: id(4), username: 'RiverShark' },
    })
  ).toBe(false);

  const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');
  const chatSource = read('src/components/messenger/dock/MessengerChat.jsx');
  const cssSource = read('src/components/messenger/dock/MessengerDock.css');

  expect(chatSource).toContain('const official = isOfficialMessengerAccount(conversation);');
  expect(chatSource).toContain('!official && conversation.relationshipTags?.length > 0');
  expect(chatSource).toContain(
    'lastRow.getBoundingClientRect().height > scroll.current.clientHeight * 0.75'
  );

  expect(cssSource).toMatch(
    /\.messenger-dock\s+\.dock-conversation\s+strong:has\(a\)\s*\{[\s\S]*?white-space:\s*nowrap;/
  );
  expect(cssSource).toMatch(
    /\.dock-chat-person\s+small\s*\{[\s\S]*?white-space:\s*nowrap;[\s\S]*?text-overflow:\s*ellipsis;/
  );
  expect(cssSource).toMatch(
    /\.dock-chat-messages\s*\{[\s\S]*?-webkit-overflow-scrolling:\s*touch;[\s\S]*?touch-action:\s*pan-y;/
  );
});

it('separates Smarter.Poker Official read-only broadcaster from Support, parses structured alerts and bug reports, and wires dock parity with zero hover rules', () => {
  expect(
    isOfficialBroadcastAccount({
      id: id(92),
      otherUser: { id: SMARTER_POKER_OFFICIAL_ID, username: 'smarterpoker' },
    })
  ).toBe(true);
  expect(
    isOfficialBroadcastAccount({
      id: id(93),
      otherUser: { id: SMARTER_POKER_SUPPORT_ID, username: 'support' },
    })
  ).toBe(false);

  expect(
    officialConversationPreview(
      'AI AGENT NEEDED\nSeverity: critical\nTitle: Engine Cutover Certificate Missing'
    )
  ).toEqual({
    badge: 'CRITICAL',
    tone: 'critical',
    text: 'Engine Cutover Certificate Missing',
  });
  expect(
    officialConversationPreview(
      'Bug Report [HIGH]\nSubject: Seat 5 Bet Slider Clipped\nReference: CA-99887766'
    )
  ).toEqual({
    badge: 'BUG',
    tone: 'critical',
    text: 'Seat 5 Bet Slider Clipped',
  });

  const ticketUuid = 'a656c500-b763-49d4-bcca-55638b339bf8';
  const bugMessage = {
    id: id(94),
    sender_id: SMARTER_POKER_OFFICIAL_ID,
    content: [
      'Bug Report [HIGH]',
      'Subject: Seat 5 Bet Slider Clipped',
      'Reference: CA-99887766',
      'Reporter: River Shark (@rivershark)',
      'Priority: High',
      'Page: /table/9',
      '',
      'Slider clips at 375x667.',
      '',
      'Route: /hub/club-arena/table/9',
      'Build: d9e8766fae55',
      'Viewport: 375x667 @2x',
      '',
      'Open Ticket Queue: https://smarter.poker/admin?tab=players',
      `Record: user_feedback ${ticketUuid}`,
      'Reporter Profile: https://smarter.poker/hub/user/rivershark',
    ].join('\n'),
  };

  expect(officialBugReportControls(bugMessage)).toEqual({ queueHref: '/admin?tab=players' });
  expect(officialBugReportControls({ ...bugMessage, sender_id: id(4) })).toBeNull();
  const parsed = parseOfficialBugReport(bugMessage);
  expect(parsed?.subject).toBe('Seat 5 Bet Slider Clipped');
  expect(parsed?.page).toBe('/hub/club-arena/table/9');
  expect(parsed?.buildSha).toBe('d9e8766fae55');
  expect(parsed?.viewport).toBe('375x667 @2x');
  expect(parsed?.description).toBe('Slider clips at 375x667.');

  const handoff = formatBugReportHandoff(bugMessage);
  expect(handoff).toContain('SMARTER.POKER BUG REPORT AI HANDOFF');
  expect(handoff).toContain('Owning Repository: Smarter-Poker-Club-Arena');
  expect(handoff).toContain('Client Build: d9e8766fae55');
  expect(handoff).not.toContain('\u2014');

  expect(
    reliabilityIncidentControls({
      id: id(95),
      sender_id: SMARTER_POKER_OFFICIAL_ID,
      content: 'AI AGENT NEEDED\nBody',
      media_metadata: { kind: 'reliability_incident', incident_id: ticketUuid },
    })
  ).toEqual({
    incidentId: ticketUuid,
    href: `/hub/reliability/incidents/${ticketUuid}`,
  });
  expect(
    reliabilityIncidentBadge({
      state: 'ready',
      incident: { status: 'resolved', lastResolvedAt: '2026-12-26T20:00:00Z' },
    })
  ).toEqual({
    state: 'resolved',
    label: 'Resolved',
    resolvedAt: '2026-12-26T20:00:00Z',
  });

  const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');
  const chatSource = read('src/components/messenger/dock/MessengerChat.jsx');
  const dockSource = read('src/components/messenger/dock/MessengerDock.jsx');
  const cssSource = read('src/components/messenger/dock/MessengerDock.css');

  expect(chatSource).toContain('DockOfficialCard');
  expect(chatSource).toContain('data-testid="dock-official-readonly"');
  expect(chatSource).toContain('Copy AI Handoff');
  expect(chatSource).toContain('Message Support');
  expect(chatSource).toContain('New Alert Below');
  expect(chatSource).toContain('sp:messenger-read-updated');
  expect(dockSource).toContain('officialConversationPreview');
  expect(cssSource).not.toMatch(/:hover\b/);
  expect(cssSource).toMatch(
    /\.dock-official-message\s+\.dock-message-bubble[\s\S]*?user-select:\s*text;/
  );
});

it('Phase 3: coalesces N->1 incident status probes, folds same-page bug bursts, elevates unread CRITICAL alerts, maps route code targets, and wires full dock triage parity', async () => {
  expect(
    shouldElevateOfficialConversation({
      id: id(101),
      otherUser: { id: SMARTER_POKER_OFFICIAL_ID, username: 'smarterpoker' },
      unreadCount: 1,
      lastMessage: 'AI AGENT NEEDED\nSeverity: critical\nTitle: Engine Health Lag',
    })
  ).toBe(true);
  expect(
    shouldElevateOfficialConversation({
      id: id(101),
      otherUser: { id: SMARTER_POKER_OFFICIAL_ID, username: 'smarterpoker' },
      unreadCount: 0,
      lastMessage: 'AI AGENT NEEDED\nSeverity: critical\nTitle: Engine Health Lag',
    })
  ).toBe(false);

  clearReliabilityIncidentClientCache();
  let rpcCount = 0;
  const nonOwnerClient = {
    rpc: async () => {
      rpcCount += 1;
      return { data: null, error: { code: '42501', message: 'not_authorized' } };
    },
  };
  const results = await Promise.all(
    [1, 2, 3, 4, 5].map((n) => readReliabilityIncidentOnce(nonOwnerClient, id(200 + n)))
  );
  expect(rpcCount).toBe(1);
  expect(results.every((r) => r.state === 'not_authorized')).toBe(true);

  const triagedId = id(301);
  const events: Array<[string, string]> = [];
  const off = subscribeReliabilityIncidentUpdates(
    (evt: { incidentId: string; triageState: string }) => {
      events.push([evt.incidentId, evt.triageState]);
    }
  );
  publishReliabilityIncidentTriage(triagedId, 'claimed');
  off();
  expect(events).toEqual([[triagedId, 'claimed']]);
  expect(
    reliabilityIncidentBadge({ state: 'ready', incident: { id: triagedId, status: 'open' } }, null)
  ).toEqual({
    state: 'claimed',
    label: 'Claimed',
    resolvedAt: null,
  });
  expect(
    reliabilityIncidentBadge(
      { state: 'not_authorized', incident: null },
      { owner_triage_status: 'resolved', owner_triaged_at: '2026-12-27T02:00:00Z' }
    )
  ).toEqual({
    state: 'resolved',
    label: 'Resolved',
    resolvedAt: '2026-12-27T02:00:00Z',
  });
  clearReliabilityIncidentClientCache();

  expect(normalizeOfficialBugBurstPage('/hub/club-arena/table/42?seat=5')).toBe(
    '/hub/club-arena/table/:id'
  );
  const makeBug = (n: number, tableId: number) => ({
    id: id(400 + n),
    sender_id: SMARTER_POKER_OFFICIAL_ID,
    content: [
      'Bug Report [HIGH]',
      `Subject: Action Buttons Frozen #${n}`,
      `Reference: CA-0000000${n}`,
      'Priority: High',
      `Page: /table/${tableId}`,
      '',
      `Freeze #${n}.`,
      '',
      `Route: /hub/club-arena/table/${tableId}`,
      'Build: b77b0ae69465',
      'Viewport: 390x844 @3x',
      'Breadcrumbs: 02:10:00 WS_RECONNECTING | 02:10:03 ERROR TablePage Timeout',
      '',
      `Record: user_feedback ${id(500 + n)}`,
    ].join('\n'),
  });
  const bugA = makeBug(1, 10);
  const bugB = makeBug(2, 20);
  expect(classifyOfficialThreadMessage(bugA)).toBe('bug_report');
  const bursts = groupOfficialAlertStorms([bugA, bugB]);
  expect(bursts).toHaveLength(1);
  expect(bursts[0].groupKind).toBe('bug_burst');
  expect(bursts[0].latest.id).toBe(bugB.id);
  expect(bursts[0].earlier.map((m: { id: string }) => m.id)).toEqual([bugA.id]);

  expect(parseOfficialBugReport(bugB)?.breadcrumbs).toBe(
    '02:10:00 WS_RECONNECTING | 02:10:03 ERROR TablePage Timeout'
  );
  expect(resolveBugReportCodeTargets('/hub/club-arena/table/20', true).files).toContain(
    'src/pages/TablePage.tsx'
  );
  const swarmBrief = formatBatchOfficialHandoff([bugB]);
  expect(swarmBrief).toContain('SMARTER.POKER MULTI-ISSUE AI SWARM BRIEF\nOpen Items: 1');
  expect(swarmBrief).toContain('Action Buttons Frozen #2');
  expect(swarmBrief).not.toContain('\u2014');

  const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');
  const chatSource = read('src/components/messenger/dock/MessengerChat.jsx');
  const dockSource = read('src/components/messenger/dock/MessengerDock.jsx');
  const cssSource = read('src/components/messenger/dock/MessengerDock.css');

  expect(chatSource).toContain('data-testid="dock-official-triage-bar"');
  expect(chatSource).toContain('Resolve & Notify');
  expect(chatSource).toContain('Copy Open');
  expect(chatSource).toContain('reconcileMessengerMessage');
  expect(chatSource).toContain('renderDockBodyWithLinks');
  expect(dockSource).toContain('shouldElevateOfficialConversation');
  expect(cssSource).toContain('.dock-message-link');
  expect(cssSource).not.toMatch(/:hover\b/);
});
