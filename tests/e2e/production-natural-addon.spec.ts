import { createClient } from '@supabase/supabase-js';
import { readFile } from 'node:fs/promises';
import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { isReadOnlySpectatorSocketType } from './support/spectatorSocketRead';
import {
  admitNaturalAddOn,
  completeAddOnRoster,
  selectAddOnObserver,
  synchronizeAddOnObservers,
  addOnWindow,
  readAddOnCard,
  countdownSeconds,
  hasNaturalAddOnIncrement,
  forbiddenAddOnParticipation,
  suppressedObserverReward,
  suppressedObserverAway,
  type AddOnTable,
} from './support/naturalAddOnWitness';

// This is opt-in through the maintained provider. No synthetic events or raw
// socket/token/hand-state traces are saved. SQL hand-overlap proof is separate.
test.use({ viewport: { width: 393, height: 852 }, trace: 'off', video: 'off' });
test('a live table proves tournament-wide add-on count and its public minute', async ({
  browser,
  context,
  request,
}, info) => {
  test.setTimeout(12 * 60_000);
  const tournamentId = admitNaturalAddOn({
    natural_addon_tournament_id: process.env.NATURAL_ADDON_TOURNAMENT_ID,
    engine_sha: process.env.EXPECTED_ENGINE_SHA,
  });
  const accountFile = process.env.E2E_TEST_ACCOUNT_FILE;
  if (!accountFile) throw new Error('UNKNOWN: maintained reserved account record missing');
  const account = JSON.parse(await readFile(accountFile, 'utf8'));
  if (
    !/^ca-customization-cert-postdeploy-.*@example\.invalid$/.test(String(account.email)) ||
    account.email !== process.env.SP_EMAIL
  )
    throw new Error('Natural add-on observation refuses a non-reserved identity');
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('UNKNOWN: provider read-only roster access missing');
  // Service authority is used ONLY by these explicit SELECTs to prove completeness,
  // never installed in a browser or used for an Auth/gameplay mutation.
  const db = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(10_000) }),
    },
  });
  const columns =
    'id,status,current_level,late_reg_levels,rebuy_levels,late_reg_mins,started_at,addon_from_start,add_on_available,addon_period_triggered,addon_period_started_at,addon_period_ends_at,addon_cost,addon_chips,buy_in_amount,starting_chips,prize_pool_finalized';
  const contexts: BrowserContext[] = [];
  let representativeCapture: Promise<void> | undefined;
  const pages = new Map<string, Page>();
  const received = new Map<string, Set<string>>();
  const blocked: { tableId: string; transport: string; operation: string }[] = [];
  const evidence: Record<string, any> = {
    tournamentId,
    source: 'natural-production-spectator',
    browserCoverage: 'one stable live table; not all-table browser certification',
    countCoverage: 'complete tournament-wide authoritative unique-player count',
    participantDeviceAcknowledgements: false,
    handOverlapProof: 'separate SQL evidence required',
    rosterReads: [],
    observations: [],
    counterChanges: [],
    purchaseSignals: [],
    suppressedRewards: [],
    suppressedAway: [],
    admissionReads: [],
  };
  async function readBoard() {
    const [board, tables] = await Promise.all([
      db.from('tournaments').select(columns).eq('id', tournamentId).maybeSingle(),
      db
        .from('tables')
        .select('id,status,tournament_id', { count: 'exact' })
        .eq('tournament_id', tournamentId)
        .order('id')
        .range(0, 999),
    ]);
    if (board.error || tables.error || !board.data)
      throw new Error('UNKNOWN: authoritative tournament/complete roster read failed');
    evidence.rosterReads.push({
      at: Date.now(),
      count: tables.count,
      rows: tables.data,
      board: board.data,
    });
    return {
      board: board.data,
      roster: completeAddOnRoster(tables.data as AddOnTable[] | null, tables.count, tournamentId),
    };
  }
  async function admission(expected: boolean, phase: string) {
    const startedAt = Date.now();
    const [registration, rebuy] = await Promise.all([
      db.rpc('fn_tournament_late_registration_open', { p_tournament_id: tournamentId }),
      db.rpc('fn_ca_tournament_rebuy_window', { p_tournament_id: tournamentId }),
    ]);
    if (registration.error || rebuy.error)
      throw new Error('UNKNOWN: authoritative admission read failed');
    evidence.admissionReads.push({
      phase,
      startedAt,
      finishedAt: Date.now(),
      registration: registration.data,
      rebuy: rebuy.data,
    });
    expect(registration.data, `Registration at ${phase}`).toBe(expected);
    expect(rebuy.data?.open, `Rebuy at ${phase}`).toBe(expected);
  }
  async function completeAddOnCount() {
    const users = new Set<string>();
    let offset = 0;
    while (true) {
      const result = await db
        .from('tournament_players')
        .select('user_id')
        .eq('tournament_id', tournamentId)
        .eq('add_on', true)
        .order('user_id')
        .range(offset, offset + 249);
      if (result.error || !result.data) throw new Error('UNKNOWN: add-on count read failed');
      for (const row of result.data) users.add(row.user_id);
      if (result.data.length < 250) return users.size;
      offset += 250;
      if (offset > 10000) throw new Error('UNKNOWN: add-on roster exceeds observation budget');
    }
  }
  async function engineIdentity() {
    const response = await request.get(
      `https://engine.smarter.poker/health?addon_observation=${Date.now()}`,
      { timeout: 10_000 }
    );
    expect(response.ok(), 'UNKNOWN: engine health unreadable').toBe(true);
    const health = await response.json();
    expect(health.releaseSha, 'Serving full engine release changed').toBe(
      process.env.EXPECTED_ENGINE_SHA
    );
    const identity = {
      releaseSha: health.releaseSha,
      version: health.version,
      instance: health.instanceId ?? health.instance_id ?? health.instance,
    };
    if (typeof identity.instance !== 'string' || !identity.instance)
      throw new Error('UNKNOWN: engine instance unavailable');
    return identity;
  }
  const state = await context.storageState();
  async function openTable(tableId: string) {
    received.delete(tableId);
    const observer = await browser.newContext({
      storageState: state,
      viewport: { width: 393, height: 852 },
      serviceWorkers: 'block',
    });
    contexts.push(observer);
    await observer.route('**/*', async (route) => {
      const req = route.request();
      const requestUrl = new URL(req.url());
      if (suppressedObserverReward(req.method(), requestUrl)) {
        evidence.suppressedRewards.push({ tableId, operation: requestUrl.pathname });
        await route.abort('blockedbyclient');
        return;
      }
      let body: unknown;
      try {
        body = req.postDataJSON();
      } catch {
        /* Malformed writes remain refused. */
      }
      if (suppressedObserverAway(req.method(), requestUrl, account.id, tableId, body)) {
        evidence.suppressedAway.push({ tableId, operation: '/away', at: Date.now() });
        await route.abort('blockedbyclient');
        return;
      }
      if (forbiddenAddOnParticipation(req.method(), requestUrl, account.id, body)) {
        blocked.push({ tableId, transport: 'http', operation: new URL(req.url()).pathname });
        await route.abort('blockedbyclient');
      } else await route.continue();
    });
    await observer.routeWebSocket(
      () => true,
      (client) => {
        const engine = new URL(client.url()).hostname === 'engine.smarter.poker';
        const server = client.connectToServer();
        server.onMessage((message) => {
          if (!engine) {
            try {
              const frame = JSON.parse(String(message));
              if (
                frame.event === 'broadcast' &&
                frame.payload?.event === 'purchase_committed' &&
                frame.topic === `realtime:tournament-purchases:${tournamentId}`
              )
                evidence.purchaseSignals.push({ tableId, at: Date.now() });
            } catch {
              /* Retain only the named signal time, never raw frames. */
            }
          }
          if (engine) {
            try {
              const frame = JSON.parse(String(message));
              if (frame.tableId === tableId && typeof frame.type === 'string') {
                const types = received.get(tableId) ?? new Set<string>();
                types.add(frame.type);
                received.set(tableId, types);
              }
            } catch {
              /* Real bytes still reach the served consumer unchanged. */
            }
          }
          client.send(message);
        });
        client.onMessage((message) => {
          if (engine) {
            let type = '';
            try {
              type = String(JSON.parse(String(message)).type || '');
            } catch {
              /* refused */
            }
            if (!isReadOnlySpectatorSocketType(type, message)) {
              blocked.push({ tableId, transport: 'websocket', operation: type || 'unreadable' });
              return;
            }
          }
          server.send(message);
        });
      }
    );
    const page = await observer.newPage();
    await page.exposeFunction('__observeAddOnCount', (count: number) => {
      evidence.counterChanges.push({ tableId, at: Date.now(), count });
    });
    await page.addInitScript(() => {
      let last: number | undefined;
      const observer = new MutationObserver(() => {
        const text = document.querySelector('[aria-label="Players Who Took Add-On"]')?.textContent;
        if (!text || !/^[\d,]+$/.test(text.trim())) return;
        const count = Number(text.replaceAll(',', ''));
        if (count === last) return;
        last = count;
        (window as any).__observeAddOnCount(count);
      });
      observer.observe(document, { subtree: true, childList: true, characterData: true });
    });
    await page.goto(
      new URL(
        `table/${tableId}`,
        `${process.env.ARENA_BASE_URL || 'https://smarter.poker/hub/club-arena'}/`
      ).href,
      { waitUntil: 'domcontentloaded', timeout: 30_000 }
    );
    pages.set(tableId, page);
    await expect
      .poll(() => received.get(tableId)?.has('SNAPSHOT') ?? false, {
        timeout: 20_000,
        message: `UNKNOWN: table ${tableId} never supplied its real snapshot`,
      })
      .toBe(true);
    return page;
  }
  async function rendered(
    tableId: string,
    page: Page,
    window: NonNullable<ReturnType<typeof addOnWindow>>,
    phase: string
  ) {
    const current = await readAddOnCard(page, {
      cost: window.cost.toLocaleString('en-US'),
      chips: window.chips.toLocaleString('en-US'),
    });
    evidence.cardSamples ??= [];
    evidence.cardSamples.push({ tableId, phase, ...current });
    expect(current.readinessPassed, `Add-on card is not ready for ${tableId} at ${phase}`).toBe(
      true
    );
    expect(current.titleVisible).toBe(true);
    expect(current.closingVisible).toBe(true);
    expect(current.pausedVisible).toBe(true);
    expect(current.cost).toBe(window.cost.toLocaleString('en-US'));
    expect(current.chips).toBe(window.chips.toLocaleString('en-US'));
    expect(current.timerCount, 'Exactly one rendered add-on timer').toBe(1);
    const seconds = countdownSeconds(current.text);
    const countdown = {
      ...current,
      seconds,
      driftSeconds: Math.abs(seconds - Math.ceil((window.end - current.at) / 1000)),
    };
    evidence.countdownSamples ??= [];
    evidence.countdownSamples.push({ tableId, phase, ...countdown });
    expect(seconds).toBeGreaterThan(0);
    expect(seconds).toBeLessThanOrEqual(60);
    expect(
      countdown.driftSeconds,
      'Rendered countdown differs from durable deadline'
    ).toBeLessThanOrEqual(3);
    evidence.observations.push({
      tableId,
      phase,
      ...countdown,
      receivedTypes: [...(received.get(tableId) ?? [])],
    });
    return seconds;
  }
  try {
    evidence.engineBefore = await engineIdentity();
    const initial = await readBoard();
    evidence.initialRoster = initial.roster;
    await admission(true, 'before-addon');
    expect(initial.board.status).toBe('RUNNING');
    expect(initial.board.add_on_available).toBe(true);
    if (initial.board.addon_period_triggered || initial.board.addon_period_started_at)
      throw new Error('UNKNOWN: add-on already opened before the live observer was ready');
    let ids = [selectAddOnObserver(initial.roster)];
    await openTable(ids[0]);
    let readyAt = Date.now();
    const deadline = readyAt + 8 * 60_000;
    let window: ReturnType<typeof addOnWindow> = null;
    while (Date.now() < deadline) {
      const current = await readBoard();
      window = addOnWindow(current.board);
      const currentIds = current.roster.map((row) => row.id).sort();
      if (window) {
        expect(currentIds, 'UNKNOWN: observed table left the opening live roster').toContain(
          ids[0]
        );
        evidence.openingRoster = current.roster;
        evidence.observerReadyAt = readyAt;
        evidence.observedTableIds = ids;
        break;
      }
      const priorIds = ids;
      ({ ids, readyAt } = await synchronizeAddOnObservers(
        ids,
        [selectAddOnObserver(current.roster, ids[0])],
        readyAt,
        {
          open: openTable,
          close: async (id) => {
            await pages.get(id)!.context().close();
            pages.delete(id);
            received.delete(id);
          },
        }
      ));
      if (ids.join(',') !== priorIds.join(',')) {
        evidence.rosterSynchronizations ??= [];
        evidence.rosterSynchronizations.push({ priorIds, ids, readyAt });
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    if (!window) throw new Error('UNKNOWN: no natural add-on within the bounded observation');
    if (window.start < readyAt || Date.now() - window.start > 10_000)
      throw new Error('UNKNOWN: natural opening was missed or observed too late');
    evidence.window = window;
    await admission(true, 'opened');
    const first = await Promise.all(
      ids.map((id) => rendered(id, pages.get(id)!, window!, 'opened'))
    );
    // Supplementary image capture must not serialize or abort minute-long proof.
    const captureTableId = ids[0];
    representativeCapture = (async () => {
      const startedAt = Date.now();
      try {
        const body = await pages.get(captureTableId)!.screenshot({ timeout: 5000 });
        await info.attach(`${captureTableId}-opened`, { body, contentType: 'image/png' });
        evidence.representativeCapture = {
          tableId: captureTableId,
          startedAt,
          finishedAt: Date.now(),
          status: 'passed',
        };
      } catch (error) {
        evidence.representativeCapture = {
          tableId: captureTableId,
          startedAt,
          finishedAt: Date.now(),
          status: 'failed',
          error: String(error),
        };
      }
    })();
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const second = await Promise.all(
      ids.map((id) => rendered(id, pages.get(id)!, window!, 'progressing'))
    );
    second.forEach((seconds, index) => expect(seconds).toBeLessThan(first[index]));
    await admission(true, 'progressing');
    // Observe the whole minute before deciding whether a natural incremental
    // purchase occurred. Its absence must not erase independent window proof.
    const originalPageEnds: Record<string, number> = {};
    const committedCount = await completeAddOnCount();
    const renderedCounts = await Promise.all(
      ids.map(async (id) => {
        let count = NaN;
        await expect
          .poll(
            async () => {
              const sample = await readAddOnCard(pages.get(id)!);
              evidence.cardSamples.push({ tableId: id, phase: 'count-consistency', ...sample });
              count = /^[\d,]+$/.test(sample.count)
                ? Number(sample.count.replaceAll(',', ''))
                : NaN;
              return count;
            },
            {
              timeout: 5000,
              message: 'Live counter did not catch up with committed tournament-wide purchases',
            }
          )
          .toBeGreaterThanOrEqual(committedCount);
        return count;
      })
    );
    evidence.committedCountDuringWindow = committedCount;
    const committedAfterRenders = await completeAddOnCount();
    for (const count of renderedCounts) expect(count).toBeLessThanOrEqual(committedAfterRenders);
    evidence.counterReadBounds = { committedCount, renderedCounts, committedAfterRenders };
    evidence.counterConsistencyProof = 'passed';
    // Prove the requested reconnect once on an established page. A separate
    // cold-context boot is not needed and can consume the remaining minute.
    const lateId = ids[0];
    originalPageEnds[lateId] = Date.now();
    evidence.originalPageEnds = originalPageEnds;
    const late = pages.get(lateId)!;
    // Reload creates a real client reconnect; no injected visibility/events.
    received.delete(lateId);
    await late.reload({ waitUntil: 'domcontentloaded', timeout: 15_000 });
    await expect
      .poll(() => received.get(lateId)?.has('SNAPSHOT') ?? false, { timeout: 10_000 })
      .toBe(true);
    await rendered(lateId, late, window, 'reconnected');
    const readReconnectedCount = async () =>
      Number(
        (await late.getByLabel('Players Who Took Add-On', { exact: true }).innerText()).replaceAll(
          ',',
          ''
        )
      );
    await expect
      .poll(readReconnectedCount, { timeout: 5000 })
      .toBeGreaterThanOrEqual(committedCount);
    const reconnectedCount = await readReconnectedCount();
    const committedAfterReconnect = await completeAddOnCount();
    expect(reconnectedCount).toBeGreaterThanOrEqual(committedCount);
    expect(reconnectedCount).toBeLessThanOrEqual(committedAfterReconnect);
    evidence.reconnectCountBounds = { committedCount, reconnectedCount, committedAfterReconnect };
    evidence.reconnectProof = 'passed';
    const remaining = window.end - Date.now();
    if (remaining <= 0) throw new Error('UNKNOWN: reconnect exhausted the natural add-on window');
    if (remaining < 5000)
      throw new Error('UNKNOWN: no time remains to observe the end of the minute');
    // Brunch 42260827276 needed about eight seconds for the full-roster DOM
    // checks. Start them with headroom, then keep sampling admission to expiry.
    const beforeCloseRenderReserveMs = 15_000;
    while (Date.now() < window.end - beforeCloseRenderReserveMs) {
      await admission(true, 'during-addon');
      await new Promise((resolve) =>
        setTimeout(
          resolve,
          Math.min(1000, Math.max(0, window!.end - Date.now() - beforeCloseRenderReserveMs))
        )
      );
    }
    await Promise.all(ids.map((id) => rendered(id, pages.get(id)!, window!, 'before-close')));
    await admission(true, 'before-close');
    while (Date.now() < window.end - 1000) {
      await admission(true, 'during-addon');
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(1000, Math.max(0, window!.end - Date.now() - 1000)))
      );
    }
    await new Promise((resolve) =>
      setTimeout(resolve, Math.max(0, window!.end - Date.now() - 1000))
    );
    await admission(true, 'last-second');
    await new Promise((resolve) =>
      setTimeout(resolve, Math.max(0, window!.end - Date.now()) + 1000)
    );
    await admission(false, 'closed');
    evidence.admissionWindowProof = 'passed';
    evidence.finalCommittedAddOnCount = await completeAddOnCount();
    await Promise.all(
      ids.map(async (id) => {
        await expect(pages.get(id)!.getByText('Add-On Closes In', { exact: true })).toHaveCount(0, {
          timeout: 10_000,
        });
        evidence.observations.push({ tableId: id, phase: 'closed', at: Date.now() });
      })
    );
    evidence.dialogClosureProof = 'passed';
    const final = await readBoard();
    evidence.finalRoster = final.roster;
    expect(
      final.roster.map((row) => row.id).sort(),
      'UNKNOWN: observed table left the closing live roster'
    ).toContain(ids[0]);
    evidence.engineAfter = await engineIdentity();
    expect(evidence.engineAfter).toEqual(evidence.engineBefore);
    expect(blocked, 'Served spectator attempted a forbidden participation request').toEqual([]);
    evidence.identityAndReadOnlyProof = 'passed';
    evidence.naturalCounterIncrementBeforeReload = hasNaturalAddOnIncrement(
      ids,
      evidence.counterChanges,
      evidence.purchaseSignals,
      originalPageEnds
    );
    expect(
      evidence.naturalCounterIncrementBeforeReload,
      'No natural add-on increment reached an unchanged live page'
    ).toBe(true);
    evidence.consumerProof = 'passed';
  } finally {
    await representativeCapture;
    evidence.blockedParticipation = blocked;
    await Promise.all(contexts.map((observer) => observer.close().catch(() => undefined)));
    await info.attach('natural-addon-evidence', {
      body: Buffer.from(JSON.stringify(evidence, null, 2)),
      contentType: 'application/json',
    });
  }
});
