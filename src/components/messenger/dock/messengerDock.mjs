// UI state contains conversation IDs only. Every restored/event-driven ID is
// resolved through the authenticated workspace API before content is mounted.
export const DOCK_STORAGE_PREFIX = 'sp-messenger-dock-v1:';
export const DOCK_MAX_CHATS = 8;
export const SMARTER_POKER_OFFICIAL_ID = '2d1cd6c3-5700-4af9-a271-d4863fdab20d';
export const SMARTER_POKER_SUPPORT_ID = '7f5b582a-b07e-40c6-81cc-35fbfd74b885';
export const OFFICIAL_MESSENGER_IDS = Object.freeze([
  SMARTER_POKER_OFFICIAL_ID, // Smarter.Poker Official (@smarterpoker)
  SMARTER_POKER_SUPPORT_ID, // Smarter.Poker Support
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
export function isOfficialBroadcastAccount(target) {
  if (!target || typeof target !== 'object') return false;
  if (target.is_group || target.isAccounting) return false;
  const peer = target.otherUser && typeof target.otherUser === 'object' ? target.otherUser : target;
  if (peer.is_club_identity) return false;
  const peerId = typeof peer.id === 'string' ? peer.id.trim().toLowerCase() : '';
  if (peerId === SMARTER_POKER_SUPPORT_ID) return false;
  if (peerId === SMARTER_POKER_OFFICIAL_ID) return true;
  for (const candidate of [peer.username, peer.alias, target.pokerAlias]) {
    if (typeof candidate !== 'string') continue;
    const normalized = candidate.trim().replace(/^@/, '').toLowerCase();
    if (normalized && OFFICIAL_MESSENGER_USERNAMES.has(normalized)) return true;
  }
  return false;
}
export function officialConversationPreview(rawText, fallbackText = '') {
  const raw = typeof rawText === 'string' ? rawText.replace(/\r\n/g, '\n').trim() : '';
  const fallback = typeof fallbackText === 'string' && fallbackText ? fallbackText : raw;
  if (!raw) return { badge: null, tone: null, text: fallback };
  const firstLine = (raw.split('\n')[0] || '').trim();
  if (/^AI AGENT NEEDED\b/i.test(firstLine) || /^RELIABILITY CONTROLLER\b/i.test(firstLine)) {
    const titleMatch = raw.match(/(?:^|\n)Title:\s*([^\n]+)/i);
    const alertMatch = raw.match(/(?:^|\n)Alert(?:\s+name)?:\s*([^\n]+)/i);
    const sevMatch = raw.match(/(?:^|\n)Severity:\s*([^\n]+)/i);
    const isCrit = /\bcritical\b/i.test(sevMatch ? sevMatch[1] : '');
    const summary = (titleMatch?.[1] || alertMatch?.[1] || raw.split('\n').slice(1).find(l => l.trim()) || fallback).trim();
    return { badge: isCrit ? 'CRITICAL' : 'INCIDENT', tone: isCrit ? 'critical' : 'warning', text: summary };
  }
  if (/^CRITICAL ALERT\b/i.test(firstLine)) {
    const summary = (raw.split('\n').slice(1).find(l => l.trim()) || fallback).trim();
    return { badge: 'CRITICAL', tone: 'critical', text: summary };
  }
  const bugHeader = firstLine.match(/^(Bug Report|Help Ticket|Support Request|Suggestion)(?:\s*\[([^\]]+)\])?$/i);
  if (bugHeader) {
    const kind = bugHeader[1].toLowerCase();
    const prio = (bugHeader[2] || '').toUpperCase();
    const subjMatch = raw.match(/(?:^|\n)Subject:\s*([^\n]+)/i);
    const summary = (subjMatch?.[1] || fallback).trim();
    const isBug = kind === 'bug report';
    const tone = prio === 'CRITICAL' || prio === 'HIGH' ? 'critical' : (isBug ? 'warning' : 'info');
    return { badge: isBug ? 'BUG' : 'TICKET', tone, text: summary };
  }
  return { badge: null, tone: null, text: fallback };
}

export function shouldElevateOfficialConversation(conversation) {
  if (!isOfficialBroadcastAccount(conversation)) return false;
  if (!(Number(conversation?.unreadCount || 0) > 0)) return false;
  const rawPreview = conversation.lastMessage || conversation.last_message_preview || conversation.last_message || '';
  const preview = officialConversationPreview(rawPreview);
  return preview.tone === 'critical';
}

export const RELIABILITY_PLATFORM_SENDER_ID = SMARTER_POKER_OFFICIAL_ID;
export const RELIABILITY_INCIDENT_KIND = 'reliability_incident';
const ROUTED_BUG_RECORD_LINE = /\nRecord:\s+(?:live_help_tickets|user_feedback)\s+[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;
const ROUTED_BUG_RECORD_CAPTURE = /(?:^|\n)Record:\s+(live_help_tickets|user_feedback)\s+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i;
const ROUTED_BUG_QUEUE_LINE = /\nOpen Ticket Queue:\s+https:\/\/smarter\.poker(\/admin[^\s<]*)/;
const BUG_HEADER_FIELDS = {
  Subject: 'subject',
  Reference: 'reference',
  Reporter: 'reporter',
  Priority: 'priority',
  Page: 'page',
  Reported: 'reportedLabel',
};
const BUG_FOOTER_FIELDS = {
  'Open Ticket Queue': 'queueUrl',
  Record: 'recordLine',
  'Reporter Profile': 'profileUrl',
};
const BUG_DIAGNOSTIC_FIELDS = {
  Route: 'page',
  Viewport: 'viewport',
  Build: 'buildSha',
  Breadcrumbs: 'breadcrumbs',
  Screenshot: 'screenshotUrl',
};
const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const nonEmptyText = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

export function reliabilityIncidentControls(message) {
  if (!isPlainObject(message) || message.is_deleted) return null;
  const meta = message.media_metadata;
  if (!isPlainObject(meta) || meta.kind !== RELIABILITY_INCIDENT_KIND) return null;
  if (typeof message.sender_id !== 'string' || message.sender_id.toLowerCase() !== RELIABILITY_PLATFORM_SENDER_ID) return null;
  const incidentId = dockId(meta.incident_id) ? meta.incident_id.toLowerCase() : null;
  return { incidentId, href: incidentId ? `/hub/reliability/incidents/${incidentId}` : null };
}

export function officialBugReportControls(message) {
  if (!isPlainObject(message) || message.is_deleted) return null;
  if (typeof message.sender_id !== 'string' || message.sender_id.toLowerCase() !== RELIABILITY_PLATFORM_SENDER_ID) return null;
  if (reliabilityIncidentControls(message)) return null;
  const content = typeof message.content === 'string' ? message.content : (typeof message.text === 'string' ? message.text : '');
  if (!ROUTED_BUG_RECORD_LINE.test(content)) return null;
  const queueMatch = content.match(ROUTED_BUG_QUEUE_LINE);
  return { queueHref: queueMatch ? queueMatch[1] : null };
}

export function reliabilityMessageParts(content) {
  const value = typeof content === 'string' ? content : '';
  const lines = value.replace(/^\s*\n/, '').split('\n');
  const label = (lines[0] || '').trim().slice(0, 80) || 'AI AGENT NEEDED';
  const body = lines.slice(1).join('\n').replace(/^\n+/, '');
  return { label, body };
}

const dockIncidentCache = new Map();
const dockTriageOverrides = new Map();
const dockIncidentListeners = new Set();
let dockSettledRefusal = null;
let dockBatchQueue = [];
let dockBatchScheduled = false;
let dockActiveWorkers = 0;
const MAX_DOCK_CONCURRENT_INCIDENT_RPCS = 4;

function applyDockTriageOverlay(key, result) {
  const override = dockTriageOverrides.get(key);
  if (!override || !isPlainObject(result) || result.state !== 'ready' || !isPlainObject(result.incident)) {
    return result;
  }
  return {
    ...result,
    incident: {
      ...result.incident,
      status: override.triageState,
      resolutionState: override.triageState === 'resolved' ? 'resolved' : result.incident.resolutionState,
      lastResolvedAt: override.triageState === 'resolved'
        ? (override.triagedAt || result.incident.lastResolvedAt)
        : result.incident.lastResolvedAt,
    },
  };
}

function drainDockIncidentQueue() {
  dockBatchScheduled = false;
  while (dockActiveWorkers < MAX_DOCK_CONCURRENT_INCIDENT_RPCS && dockBatchQueue.length > 0) {
    const item = dockBatchQueue.shift();
    if (dockSettledRefusal) {
      dockIncidentCache.delete(item.key);
      item.resolve({ state: dockSettledRefusal, incident: null });
      continue;
    }
    const shouldGate = dockActiveWorkers === 0 && dockIncidentCache.size > 1 && dockBatchQueue.length > 0 && !item.probed;
    dockActiveWorkers += 1;
    Promise.resolve(item.client.rpc('fn_reliability_incident_for_owner', { p_incident_id: item.key }))
      .then(({ data, error }) => {
        dockActiveWorkers = Math.max(0, dockActiveWorkers - 1);
        if (error) {
          const code = String(error.code || '');
          const state = code === 'PGRST202' || code === '42883' ? 'function_missing'
            : code === '42501' ? 'not_authorized'
            : 'error';
          if (state === 'not_authorized' || state === 'function_missing') {
            dockSettledRefusal = state;
            while (dockBatchQueue.length > 0) {
              const waiter = dockBatchQueue.shift();
              dockIncidentCache.delete(waiter.key);
              waiter.resolve({ state: dockSettledRefusal, incident: null });
            }
          }
          dockIncidentCache.delete(item.key);
          item.resolve({ state, incident: null });
          if (dockBatchQueue.length > 0) drainDockIncidentQueue();
          return;
        }
        if (!isPlainObject(data) || !dockId(data.incident_id)) {
          item.resolve({ state: 'not_found', incident: null });
          if (dockBatchQueue.length > 0) drainDockIncidentQueue();
          return;
        }
        const ready = {
          state: 'ready',
          incident: {
            id: data.incident_id,
            title: nonEmptyText(data.title),
            alertName: nonEmptyText(data.alertname),
            severity: nonEmptyText(data.severity),
            status: nonEmptyText(data.status),
            resolutionState: nonEmptyText(data.resolution_state),
            lastResolvedAt: nonEmptyText(data.last_resolved_at),
            handoff: nonEmptyText(data.handoff),
          },
        };
        item.resolve(applyDockTriageOverlay(item.key, ready));
        if (dockBatchQueue.length > 0) drainDockIncidentQueue();
      })
      .catch(() => {
        dockActiveWorkers = Math.max(0, dockActiveWorkers - 1);
        dockIncidentCache.delete(item.key);
        item.resolve({ state: 'error', incident: null });
        if (dockBatchQueue.length > 0) drainDockIncidentQueue();
      });
    if (shouldGate) break;
  }
}

export function readReliabilityIncidentOnce(client, incidentId) {
  if (!dockId(incidentId) || !client || typeof client.rpc !== 'function') {
    return Promise.resolve({ state: 'invalid_id', incident: null });
  }
  if (dockSettledRefusal) return Promise.resolve({ state: dockSettledRefusal, incident: null });
  const key = incidentId.toLowerCase();
  if (!dockIncidentCache.has(key)) {
    const promise = new Promise((resolve) => {
      dockBatchQueue.push({ client, key, resolve, probed: dockIncidentCache.size > 0 && dockActiveWorkers > 0 });
      if (!dockBatchScheduled) {
        dockBatchScheduled = true;
        queueMicrotask(drainDockIncidentQueue);
      }
    });
    dockIncidentCache.set(key, promise);
  }
  return dockIncidentCache.get(key).then((res) => applyDockTriageOverlay(key, res));
}

export function subscribeReliabilityIncidentUpdates(listener) {
  if (typeof listener !== 'function') return () => {};
  dockIncidentListeners.add(listener);
  return () => { dockIncidentListeners.delete(listener); };
}

export function publishReliabilityIncidentTriage(incidentId, triageState, triagedAt = null) {
  if (!dockId(incidentId) || (triageState !== 'claimed' && triageState !== 'resolved' && triageState !== 'open')) return;
  const key = incidentId.toLowerCase();
  const stamp = triagedAt || new Date().toISOString();
  dockTriageOverrides.set(key, { triageState, triagedAt: stamp });
  for (const listener of dockIncidentListeners) {
    try { listener({ incidentId: key, triageState, triagedAt: stamp }); } catch { /* isolated */ }
  }
}

export function resetDockReliabilityIncidentReads() {
  dockIncidentCache.clear();
  dockTriageOverrides.clear();
  dockBatchQueue = [];
  dockBatchScheduled = false;
  dockActiveWorkers = 0;
  dockSettledRefusal = null;
}

export const resetReliabilityIncidentReads = resetDockReliabilityIncidentReads;
export const clearReliabilityIncidentClientCache = resetDockReliabilityIncidentReads;

export function reliabilityIncidentBadge(result, messageMeta = null) {
  const meta = isPlainObject(messageMeta) ? messageMeta : null;
  const metaTriage = typeof meta?.owner_triage_status === 'string'
    ? meta.owner_triage_status.trim().toLowerCase()
    : (meta?.resolved === true ? 'resolved' : '');
  const candidateIncidentId = dockId(meta?.incident_id)
    ? meta.incident_id
    : (dockId(result?.incident?.id) ? result.incident.id : null);
  const override = candidateIncidentId ? dockTriageOverrides.get(candidateIncidentId.toLowerCase()) : null;
  const effectiveTriage = override?.triageState || metaTriage;
  const hasReady = isPlainObject(result) && result.state === 'ready' && isPlainObject(result.incident);
  if (!hasReady) {
    if (effectiveTriage === 'resolved') {
      return { state: 'resolved', label: 'Resolved', resolvedAt: override?.triagedAt || meta?.owner_triaged_at || meta?.resolved_at || null };
    }
    if (effectiveTriage === 'claimed') {
      return { state: 'claimed', label: 'Claimed', resolvedAt: null };
    }
    return null;
  }
  const status = String(result.incident.status || '').trim().toLowerCase();
  const resolution = String(result.incident.resolutionState || '').trim().toLowerCase();
  if (effectiveTriage === 'resolved' || status === 'resolved' || status === 'closed' || resolution === 'resolved') {
    return {
      state: 'resolved',
      label: 'Resolved',
      resolvedAt: result.incident.lastResolvedAt || override?.triagedAt || meta?.owner_triaged_at || meta?.resolved_at || null,
    };
  }
  if (effectiveTriage === 'claimed' || ['claimed', 'acknowledged', 'in_progress', 'mitigating'].includes(status)) {
    return { state: 'claimed', label: 'Claimed', resolvedAt: null };
  }
  return { state: 'open', label: 'Open', resolvedAt: null };
}

export function reliabilityHandoffText(result, messageContent) {
  const fromIncident = result?.state === 'ready' ? nonEmptyText(result.incident?.handoff) : null;
  return fromIncident || (typeof messageContent === 'string' ? messageContent : '');
}

function splitFieldPair(line) {
  const at = line.indexOf(': ');
  if (at <= 0) return null;
  return [line.slice(0, at).trim(), line.slice(at + 2).trim()];
}

export function parseOfficialBugReport(message) {
  const controls = officialBugReportControls(message);
  if (!controls) return null;
  const raw = typeof message.content === 'string' ? message.content : (typeof message.text === 'string' ? message.text : '');
  const normalized = raw.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const meta = isPlainObject(message.media_metadata) ? message.media_metadata : {};
  const parsed = {
    kind: 'Bug Report',
    subject: '',
    reference: nonEmptyText(meta.reference) || '',
    reporter: '',
    priority: nonEmptyText(meta.priority) || '',
    page: '',
    reportedLabel: '',
    description: '',
    queueUrl: '',
    queueHref: controls.queueHref || null,
    profileUrl: '',
    recordLine: '',
    sourceTable: nonEmptyText(meta.source_table) || '',
    sourceId: dockId(meta.source_id) ? meta.source_id.toLowerCase() : '',
    reporterUserId: dockId(meta.reporter_user_id) ? meta.reporter_user_id.toLowerCase() : null,
    viewport: nonEmptyText(meta.viewport) || '',
    buildSha: nonEmptyText(meta.build_sha) || '',
    breadcrumbs: nonEmptyText(meta.breadcrumbs) || '',
    screenshotUrl: nonEmptyText(meta.screenshot_url) || '',
    resolved: meta.resolved === true,
  };
  let index = 0;
  const first = (lines[0] || '').trim();
  if (first && !splitFieldPair(first)) {
    const bracket = first.match(/\[([^\]]+)\]\s*$/);
    if (bracket && !parsed.priority) parsed.priority = bracket[1].trim();
    parsed.kind = first.replace(/\s*\[[^\]]*\]\s*$/, '').trim() || 'Bug Report';
    index = 1;
  }
  for (; index < lines.length; index += 1) {
    const pair = splitFieldPair(lines[index]);
    if (!pair || !(pair[0] in BUG_HEADER_FIELDS)) break;
    parsed[BUG_HEADER_FIELDS[pair[0]]] = pair[1];
  }
  let end = lines.length;
  while (end > index) {
    const line = lines[end - 1];
    if (!line.trim()) { end -= 1; continue; }
    const pair = splitFieldPair(line);
    if (!pair || !(pair[0] in BUG_FOOTER_FIELDS)) break;
    const key = BUG_FOOTER_FIELDS[pair[0]];
    if (key === 'recordLine') parsed.recordLine = pair[1];
    else if (key && /^https:\/\/smarter\.poker\//.test(pair[1])) parsed[key] = pair[1];
    end -= 1;
  }
  while (end > index) {
    const line = lines[end - 1];
    if (!line.trim()) { end -= 1; continue; }
    const pair = splitFieldPair(line);
    if (!pair || !(pair[0] in BUG_DIAGNOSTIC_FIELDS)) break;
    const diagKey = BUG_DIAGNOSTIC_FIELDS[pair[0]];
    if (diagKey === 'screenshotUrl') {
      if (/^(?:https:\/\/|messenger_media\/[0-9a-f-]{36}\/)/i.test(pair[1])) parsed.screenshotUrl = pair[1];
      else break;
    } else if (diagKey === 'page' && parsed.page && parsed.page !== 'Not Provided') {
      parsed.page = pair[1];
    } else if (!parsed[diagKey] || parsed[diagKey] === 'Not Provided') {
      parsed[diagKey] = pair[1];
    }
    end -= 1;
  }
  const recordMatch = normalized.match(ROUTED_BUG_RECORD_CAPTURE);
  if (recordMatch) {
    if (!parsed.sourceTable) parsed.sourceTable = recordMatch[1].toLowerCase();
    if (!parsed.sourceId) parsed.sourceId = recordMatch[2].toLowerCase();
  }
  if (!/^(?:https:\/\/|messenger_media\/[0-9a-f-]{36}\/)/i.test(parsed.screenshotUrl || '')) {
    parsed.screenshotUrl = '';
  }
  parsed.description = lines.slice(index, end).join('\n').trim();
  if (!parsed.subject) parsed.subject = 'No Subject';
  if (parsed.priority === 'Not Provided') parsed.priority = '';
  if (parsed.page === 'Not Provided') parsed.page = '';
  return parsed;
}

export function normalizeOfficialBugBurstPage(rawPage) {
  if (typeof rawPage !== 'string') return '';
  const trimmed = rawPage.trim();
  if (!trimmed || trimmed === 'Not Provided' || trimmed === 'unknown') return '';
  const withoutOrigin = trimmed.replace(/^https?:\/\/(?:www\.)?smarter\.poker(?=\/)/i, '');
  const pathOnly = withoutOrigin.split(/[?#]/)[0].trim().replace(/\/+$/, '');
  if (!pathOnly) return '/';
  const prefixed = pathOnly.startsWith('/') ? pathOnly.toLowerCase() : `/${pathOnly.toLowerCase()}`;
  return prefixed.replace(
    /\/(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d+)(?=\/|$)/gi,
    '/:id'
  );
}

export function resolveBugReportCodeTargets(rawPage, isClubArena = false) {
  const route = normalizeOfficialBugBurstPage(rawPage);
  if (isClubArena || route.startsWith('/hub/club-arena')) {
    const sub = route.replace(/^\/hub\/club-arena/, '') || '/';
    if (sub.startsWith('/table')) {
      return {
        files: ['src/pages/TablePage.tsx', 'src/components/table/'],
        tests: ['tests/unit/messengerDock.test.ts'],
      };
    }
    if (sub.startsWith('/tournaments')) {
      return {
        files: ['src/pages/TournamentDetailsPage.tsx', 'src/services/TournamentService.ts'],
        tests: ['tests/unit/'],
      };
    }
    if (/^\/(?:cashier|wallet)|\/(?:cashier|financials|agent-dashboard|settlement)/.test(sub)) {
      return {
        files: ['src/pages/CashierPage.tsx', 'src/services/WalletService.ts'],
        tests: ['tests/unit/messengerChips.test.tsx'],
      };
    }
    if (sub.startsWith('/messages') || sub.includes('messenger')) {
      return {
        files: ['src/components/messenger/dock/MessengerChat.jsx', 'src/components/messenger/dock/MessengerDock.jsx'],
        tests: ['tests/unit/messengerDock.test.ts'],
      };
    }
    return {
      files: ['src/App.tsx', 'src/components/support/FeedbackForm.tsx'],
      tests: ['tests/unit/supportTrustWorkspace.test.tsx', 'tests/unit/messengerDock.test.ts'],
    };
  }
  if (route.startsWith('/hub/messenger')) {
    return {
      files: ['pages/hub/messenger.js', 'src/components/messenger/MessageBubble.js', 'src/lib/bugReportInbox.mjs'],
      tests: ['__tests__/messenger-mobile-official-readability.law.test.mjs'],
    };
  }
  if (route.startsWith('/hub/poker-near-me') || route.startsWith('/hub/venues')) {
    return {
      files: ['pages/hub/poker-near-me/index.js', 'src/components/poker-near-me/'],
      tests: ['__tests__/wh-phase5-notifications-and-routing.law.test.mjs'],
    };
  }
  if (route.startsWith('/hub/training') || route.startsWith('/hub/academy')) {
    return {
      files: ['pages/hub/training/index.js', 'src/components/training/'],
      tests: ['__tests__/academy-bundle-budget.test.mjs'],
    };
  }
  return {
    files: ['src/components/ui/ReportBugWidget.jsx', 'src/lib/bugReportInbox.mjs'],
    tests: ['__tests__/messenger-bug-report-owner-inbox.test.mjs'],
  };
}

export function formatBugReportHandoff(message) {
  const parsed = parseOfficialBugReport(message);
  if (!parsed) return typeof message?.content === 'string' ? message.content : '';
  const isClubArena = parsed.sourceTable === 'user_feedback'
    || /^CA-/i.test(parsed.reference || '')
    || /club[- ]arena/i.test(parsed.page || '');
  const owningRepo = isClubArena
    ? 'Smarter-Poker-Club-Arena (check Smarter-Poker-World-Hub if /hub/club-arena shell)'
    : 'Smarter-Poker-World-Hub';
  const targets = resolveBugReportCodeTargets(parsed.page, isClubArena);
  const out = [
    'SMARTER.POKER BUG REPORT AI HANDOFF',
    `Kind: ${parsed.kind}`,
    `Reference: ${parsed.reference || 'Unassigned'}`,
    `Subject: ${parsed.subject}`,
    `Priority: ${parsed.priority ? parsed.priority.toUpperCase() : 'MEDIUM'}`,
    `Owning Repository: ${owningRepo}`,
    `Page Route: ${parsed.page || 'Not Provided'}`,
  ];
  if (targets.files.length > 0) out.push(`Likely Source Files: ${targets.files.join(', ')}`);
  if (targets.tests.length > 0) out.push(`Suggested Verification Suites: ${targets.tests.join(', ')}`);
  if (parsed.buildSha) out.push(`Client Build: ${parsed.buildSha}`);
  if (parsed.viewport) out.push(`Client Viewport: ${parsed.viewport}`);
  if (parsed.breadcrumbs) out.push(`Client Breadcrumbs: ${parsed.breadcrumbs}`);
  if (parsed.reporter) out.push(`Reporter: ${parsed.reporter}`);
  if (parsed.reporterUserId) out.push(`Reporter User ID: ${parsed.reporterUserId}`);
  if (parsed.reportedLabel) out.push(`Reported At: ${parsed.reportedLabel}`);
  if (parsed.sourceTable && parsed.sourceId) out.push(`Database Record: ${parsed.sourceTable} ${parsed.sourceId}`);
  if (parsed.screenshotUrl) out.push(`Screenshot URL: ${parsed.screenshotUrl}`);
  if (parsed.profileUrl) out.push(`Reporter Profile: ${parsed.profileUrl}`);
  out.push(
    '',
    'Player Report:',
    parsed.description || 'No Description Provided',
    '',
    'Required Action:',
    '1. Trace the root cause at the authoritative producer, storage, and consumer.',
    '2. Implement a 100% hard-coded source fix with regression tests in required CI.',
    '3. Deploy and verify live in production before marking resolved.',
  );
  return out.join('\n');
}

export function formatBatchOfficialHandoff(messages, incidentResultsById = {}) {
  const list = Array.isArray(messages) ? messages.filter(Boolean) : [];
  if (list.length === 0) return '';
  const seenKeys = new Set();
  const sections = [];
  for (const msg of list) {
    const inc = reliabilityIncidentControls(msg);
    if (inc) {
      const dedupeKey = inc.incidentId ? `incident:${inc.incidentId}` : `msg:${msg.id}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);
      const result = inc.incidentId && isPlainObject(incidentResultsById) ? incidentResultsById[inc.incidentId] : null;
      const parts = reliabilityMessageParts(msg.content || msg.text || '');
      const title = result?.incident?.title || result?.incident?.alertName || parts.label;
      const severity = (result?.incident?.severity || 'critical').toUpperCase();
      sections.push([
        `### Issue ${sections.length + 1}: [INCIDENT / ${severity}] ${title}`,
        ...(inc.incidentId ? [`Incident ID: ${inc.incidentId}`] : []),
        reliabilityHandoffText(result, msg.content || msg.text || '').trim(),
      ].join('\n'));
      continue;
    }
    const bug = parseOfficialBugReport(msg);
    if (bug) {
      const dedupeKey = bug.sourceTable && bug.sourceId ? `bug:${bug.sourceTable}:${bug.sourceId}` : `msg:${msg.id}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);
      const isClubArena = bug.sourceTable === 'user_feedback'
        || /^CA-/i.test(bug.reference || '')
        || /club[- ]arena/i.test(bug.page || '');
      const targets = resolveBugReportCodeTargets(bug.page, isClubArena);
      sections.push([
        `### Issue ${sections.length + 1}: [${bug.kind.toUpperCase()} / ${(bug.priority || 'MEDIUM').toUpperCase()}] ${bug.subject}`,
        `Reference: ${bug.reference || 'Unassigned'}`,
        `Owning Repository: ${isClubArena ? 'Smarter-Poker-Club-Arena' : 'Smarter-Poker-World-Hub'}`,
        `Page Route: ${bug.page || 'Not Provided'}`,
        ...(targets.files.length ? [`Likely Source Files: ${targets.files.join(', ')}`] : []),
        ...(targets.tests.length ? [`Suggested Verification Suites: ${targets.tests.join(', ')}`] : []),
        ...(bug.sourceTable && bug.sourceId ? [`Database Record: ${bug.sourceTable} ${bug.sourceId}`] : []),
        ...(bug.buildSha ? [`Client Build: ${bug.buildSha}`] : []),
        ...(bug.viewport ? [`Client Viewport: ${bug.viewport}`] : []),
        ...(bug.breadcrumbs ? [`Client Breadcrumbs: ${bug.breadcrumbs}`] : []),
        `Player Report: ${bug.description || 'No Description Provided'}`,
      ].join('\n'));
    }
  }
  if (!sections.length) return '';
  return [
    'SMARTER.POKER MULTI-ISSUE AI SWARM BRIEF',
    `Open Items: ${sections.length}`,
    '',
    sections.join('\n\n'),
    '',
    'Execution Requirements:',
    '1. Partition independent World Hub and Club Arena fixes cleanly without overlapping file edits.',
    '2. Hard-code permanent root-cause fixes with required CI regression tests (no hot fixes or runtime band-aids).',
    '3. Push, pass all required checks, complete protected squash merges, and verify live in production.',
  ].join('\n');
}

export function classifyOfficialThreadMessage(message) {
  if (!isPlainObject(message)) return 'system';
  if (reliabilityIncidentControls(message)) return 'incident';
  const content = typeof message.content === 'string' ? message.content : (typeof message.text === 'string' ? message.text : '');
  if (/^(?:AI AGENT NEEDED|CRITICAL ALERT|RELIABILITY CONTROLLER)\b/i.test(content.trim())) return 'incident';
  const bug = parseOfficialBugReport(message);
  if (bug) return /^bug report$/i.test(bug.kind) || /^BUG-/i.test(bug.reference) ? 'bug_report' : 'help_ticket';
  return 'system';
}

export function groupOfficialAlertStorms(messages) {
  const list = Array.isArray(messages) ? messages : [];
  const groups = [];
  for (const msg of list) {
    if (!msg) continue;
    const controls = reliabilityIncidentControls(msg);
    const incidentId = controls?.incidentId || null;
    const parsedBug = !controls ? parseOfficialBugReport(msg) : null;
    const bugBurstPage = parsedBug ? normalizeOfficialBugBurstPage(parsedBug.page) : '';
    const prev = groups.length > 0 ? groups[groups.length - 1] : null;
    if (incidentId && prev && prev.incidentId === incidentId) {
      prev.earlier.push(prev.latest);
      prev.latest = msg;
    } else if (!incidentId && bugBurstPage && prev && !prev.incidentId && prev.bugBurstPage === bugBurstPage) {
      prev.earlier.push(prev.latest);
      prev.latest = msg;
    } else {
      groups.push({
        latest: msg,
        earlier: [],
        incidentId,
        bugBurstPage: bugBurstPage || null,
        groupKind: incidentId ? 'incident' : (bugBurstPage ? 'bug_burst' : 'single'),
      });
    }
  }
  return groups;
}

export const dockName = conversation => conversation?.title || conversation?.otherUser?.display_name || conversation?.otherUser?.full_name || conversation?.otherUser?.username || 'Conversation';
// Only the verified viewer may render the staff field. Keep the public
// dockName for notifications, call controls and message previews.
export function dockAccount(conversation, viewerId, fallback = dockName(conversation), recordClub = null) {
  if (!conversation || conversation.is_group || conversation.isAccounting || conversation.otherUser?.is_club_identity) {
    return { name: fallback, alias: null };
  }
  const staff = conversation.staffName;
  const name = viewerId && staff?.viewerId === viewerId ? staff.realName : fallback;
  const alias = conversation.pokerAlias?.replace(/^@/, '');
  const distinct = alias && alias.toLowerCase() !== name.replace(/^@/, '').toLowerCase();
  const label = { name, alias: distinct ? '@' + alias : null };
  // The player's record, in the club chosen for this chat. recordClub comes from the chat's own
  // chip bar, whose clubs the server names for exactly the people who may open that record there.
  // It is never reused for another viewer or peer. Platform service identities are nobody's player.
  // A link is only an entry point: the record page verifies access again.
  const playerId = conversation.otherUser?.id;
  if (!isOfficialMessengerAccount(conversation) && alias && viewerId &&
      recordClub?.viewerId === viewerId && dockId(recordClub.clubId) &&
      dockId(playerId) && recordClub.playerId === playerId) {
    return { ...label, adminPath: '/hub/club-arena/clubs/' + recordClub.clubId + '/members/' + playerId };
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
