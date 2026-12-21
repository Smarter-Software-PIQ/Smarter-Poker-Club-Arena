// LAW (2026-12-20): a Club Arena page never asks a route for more than the
// route accepts because EVENTS arrived quickly.
//
// What a person saw: "Too many requests" in the floating messenger's inbox and
// chat, and "Read Status Is Busy Right Now", while a group conversation was
// lively and they had touched nothing; and, with four tables open, HUD plates
// that stopped refreshing and a HUD popup that would not open.
//
// The cause in every case: the page answered each event (a realtime row, a
// notice from another tab, its own earlier request, a new hand at one of
// several tables) with its own request, so the request rate was the event
// rate, and the routes count per session per minute:
//   World Hub  /api/messenger/get-conversations, get-messages   120 a minute
//   World Hub  /api/messenger/mark-read                           30 a minute
//   engine     /hud/table, /hud/player, /hud/me (together)        60 a minute
//
// Each case is pinned by driving the real pacing code with a fake clock.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRequestPacer, retryAfterMs } from '../src/lib/requestPacer.mjs';
import { createDockInboxSync } from '../src/components/messenger/dock/dockInboxSync.mjs';
import {
  createDockMessageReads,
  createDockReadSaves,
} from '../src/components/messenger/dock/dockChatPacing.mjs';
import * as pacing from '../src/components/messenger/dock/dockRequestPacing.mjs';
import {
  READ_RETRY_DELAYS_MS,
  isRetryableReadFailure,
  persistReadWithRetry,
} from '../src/components/messenger/dock/messengerReadRetry.mjs';
import * as hud from '../src/services/playerHud/PlayerHudService';
import * as budget from '../server/src/shared/playerHudRequestBudget';

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');
const DOCK = 'src/components/messenger/dock';

// A clock the test moves by hand. Timers fire in order as time passes.
const clock = (start = 1_000_000) => {
  let at = start;
  let next = 1;
  const timers = new Map<number, { due: number; fn: () => void }>();
  const settle = async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  };
  return {
    now: () => at,
    setTimer: (fn: () => void, ms: number) => {
      const id = next++;
      timers.set(id, { due: at + Math.max(0, ms), fn });
      return id;
    },
    clearTimer: (id: unknown) => void timers.delete(id as number),
    waiting: () => timers.size,
    async advance(ms: number) {
      const end = at + ms;
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, timer]) => timer.due <= end)
          .sort((a, b) => a[1].due - b[1].due)[0];
        if (!due) break;
        timers.delete(due[0]);
        at = Math.max(at, due[1].due);
        due[1].fn();
        await settle();
      }
      at = end;
      await settle();
    },
  };
};

describe('the request pacer', () => {
  it('starts the first request at once and answers a burst with one trailing request', async () => {
    const time = clock();
    const pacer = createRequestPacer({ maxPerWindow: 100, gapMs: 1000, ...time });
    const ran: string[] = [];
    pacer.schedule('a', () => void ran.push('first'));
    expect(ran).toEqual(['first']);
    for (let i = 0; i < 20; i++) pacer.schedule('a', () => void ran.push(`burst-${i}`));
    expect(ran).toEqual(['first']);
    await time.advance(999);
    expect(ran).toEqual(['first']);
    await time.advance(1);
    // The newest work runs, once: never a queue of twenty.
    expect(ran).toEqual(['first', 'burst-19']);
    await time.advance(60_000);
    expect(ran).toHaveLength(2);
  });

  it('never starts a key again while its request is still in flight', async () => {
    const time = clock();
    const pacer = createRequestPacer({ maxPerWindow: 100, ...time });
    let finish = () => {};
    let started = 0;
    const slow = () => {
      started += 1;
      return new Promise<void>((done) => (finish = done));
    };
    pacer.schedule('a', slow);
    pacer.schedule('a', slow);
    pacer.schedule('a', slow);
    await time.advance(5_000);
    expect(started).toBe(1);
    finish();
    await time.advance(0);
    expect(started).toBe(2);
  });

  it('holds every key together to the budget of the window', async () => {
    const time = clock();
    const pacer = createRequestPacer({ maxPerWindow: 5, windowMs: 60_000, ...time });
    let started = 0;
    for (let i = 0; i < 12; i++) pacer.schedule(`row-${i}`, () => void started++);
    expect(started).toBe(5);
    await time.advance(59_999);
    expect(started).toBe(5);
    await time.advance(1);
    expect(started).toBe(10);
    await time.advance(60_000);
    expect(started).toBe(12);
  });

  it('starts nothing inside a refused window, then starts what was waiting', async () => {
    const time = clock();
    const pacer = createRequestPacer({ maxPerWindow: 100, gapMs: 100, ...time });
    let started = 0;
    pacer.schedule('a', () => void started++);
    pacer.pauseFor(retryAfterMs({ retryAfter: 42 }));
    pacer.schedule('a', () => void started++);
    pacer.schedule('b', () => void started++);
    await time.advance(41_999);
    expect(started).toBe(1);
    await time.advance(1);
    expect(started).toBe(3);
  });

  it('reads the wait a refusal named, and a minute when it named none', () => {
    expect(retryAfterMs({ retryAfter: 7 })).toBe(7_000);
    expect(retryAfterMs({ retryAfter: '12' })).toBe(12_000);
    expect(retryAfterMs({})).toBe(60_000);
    expect(retryAfterMs(null)).toBe(60_000);
  });
});

describe('the floating messenger reads its inbox at its own pace', () => {
  const dock = (time: ReturnType<typeof clock>) => {
    const calls: string[] = [];
    let refuse: { status: number; retryAfter?: number } | null = null;
    const sync = createDockInboxSync({
      readInbox: async (catchUp: boolean) => {
        calls.push(catchUp ? 'inbox+catchUp' : 'inbox');
        if (refuse) {
          const failure = refuse;
          refuse = null;
          sync.refused(failure);
        }
      },
      resolveIncoming: async (id: string) => void calls.push(`resolve:${id}`),
      ...time,
    });
    return { sync, calls, refuseNext: (failure: typeof refuse) => (refuse = failure) };
  };

  it('budgets are at most half of what World Hub accepts on each route', () => {
    expect(pacing.WORLD_HUB_READS_PER_MINUTE).toBe(120);
    expect(pacing.WORLD_HUB_WRITES_PER_MINUTE).toBe(30);
    expect(pacing.DOCK_INBOX_READS_PER_MINUTE).toBeLessThanOrEqual(60);
    expect(pacing.DOCK_MESSAGE_READS_PER_MINUTE).toBeLessThanOrEqual(60);
    expect(pacing.DOCK_READ_SAVES_PER_MINUTE).toBeLessThanOrEqual(15);
    // The per-key delays alone already fit the budgets for one conversation.
    expect(60_000 / pacing.DOCK_INBOX_REREAD_DELAY_MS).toBeLessThanOrEqual(
      pacing.DOCK_INBOX_READS_PER_MINUTE / 2
    );
    expect(60_000 / pacing.DOCK_READ_SAVE_DELAY_MS).toBeLessThanOrEqual(
      pacing.DOCK_READ_SAVES_PER_MINUTE
    );
  });

  it('one message is answered at once: one resolve and one list read', async () => {
    const time = clock();
    const { sync, calls } = dock(time);
    sync.incoming('chat-1');
    sync.inboxChanged();
    await time.advance(0);
    expect(calls.sort()).toEqual(['inbox', 'resolve:chat-1']);
  });

  it('a lively minute (two messages a second in three conversations) stays inside the budget', async () => {
    const time = clock();
    const { sync, calls } = dock(time);
    for (let tick = 0; tick < 119; tick++) {
      const chat = `chat-${tick % 3}`;
      sync.incoming(chat); // the realtime row
      sync.inboxChanged(); // the list
      sync.inboxChanged(); // the chat's own read receipt (onRead)
      sync.broadcast(() => {})(pacing.UNREAD_SYNC_CHANNEL, pacing.UNREAD_SYNC_MESSAGE);
      sync.peerNotice(pacing.UNREAD_SYNC_MESSAGE); // ... and its echo
      await time.advance(500);
    }
    // The old dock sent four inbox requests per message: 480 in this minute.
    expect(calls.length).toBeLessThanOrEqual(pacing.DOCK_INBOX_READS_PER_MINUTE);
    expect(calls.length).toBeLessThanOrEqual(pacing.WORLD_HUB_READS_PER_MINUTE / 2);
    // Every conversation was still resolved and the list still read.
    for (const chat of ['chat-0', 'chat-1', 'chat-2'])
      expect(calls.filter((call) => call === `resolve:${chat}`).length).toBeGreaterThan(0);
    expect(calls.filter((call) => call.startsWith('inbox')).length).toBeGreaterThan(0);
    // What was still waiting is answered once the minute has room again.
    const before = calls.length;
    await time.advance(120_000);
    expect(calls.length).toBeGreaterThan(before);
    expect(calls.length - before).toBeLessThanOrEqual(4);
  });

  it('a return to a tab with unread in many conversations is not one request per conversation at once', async () => {
    const time = clock();
    const { sync, calls } = dock(time);
    for (let i = 0; i < 100; i++) sync.incoming(`chat-${i}`);
    await time.advance(0);
    expect(calls.length).toBe(pacing.DOCK_INBOX_READS_PER_MINUTE);
    await time.advance(180_000);
    expect(calls.length).toBe(100);
  });

  it('does not answer its own "unread changed" notice, and still answers another tab', async () => {
    const time = clock();
    const { sync, calls } = dock(time);
    const sent: unknown[][] = [];
    const broadcast = sync.broadcast((name: string, message: string) => sent.push([name, message]));
    broadcast(pacing.UNREAD_SYNC_CHANNEL, pacing.UNREAD_SYNC_MESSAGE);
    // Other tabs still receive it.
    expect(sent).toEqual([[pacing.UNREAD_SYNC_CHANNEL, pacing.UNREAD_SYNC_MESSAGE]]);
    expect(sync.peerNotice(pacing.UNREAD_SYNC_MESSAGE)).toBe(false);
    await time.advance(10_000);
    expect(calls).toEqual([]);
    // A second notice with no announcement of our own is another tab's.
    expect(sync.peerNotice(pacing.UNREAD_SYNC_MESSAGE)).toBe(true);
    await time.advance(0);
    expect(calls).toEqual(['inbox']);
    // An announcement whose echo never came does not swallow a later notice.
    broadcast(pacing.UNREAD_SYNC_CHANNEL, pacing.UNREAD_SYNC_MESSAGE);
    await time.advance(pacing.OWN_READ_NOTICE_WINDOW_MS + pacing.DOCK_INBOX_REREAD_DELAY_MS);
    expect(sync.peerNotice(pacing.UNREAD_SYNC_MESSAGE)).toBe(true);
    // Another channel's traffic passes through untouched and is never an echo.
    broadcast('smarter_poker_continuity_sync', { any: 'thing' });
    expect(sent).toHaveLength(3);
    expect(sync.peerNotice('something_else')).toBe(false);
  });

  it('waits out a refusal: nothing inside the Retry-After, one read after it', async () => {
    const time = clock();
    const { sync, calls, refuseNext } = dock(time);
    refuseNext({ status: 429, retryAfter: 37 });
    sync.inboxChanged();
    await time.advance(0);
    expect(calls).toEqual(['inbox']);
    for (let i = 0; i < 30; i++) {
      sync.inboxChanged();
      sync.incoming('chat-1');
      await time.advance(1_000);
    }
    expect(calls).toEqual(['inbox']);
    await time.advance(7_000);
    expect(calls.sort()).toEqual(['inbox', 'inbox', 'resolve:chat-1']);
    // Only "too many requests" is waited out; any other refusal is the caller's to show.
    expect(sync.refused({ status: 403 })).toBe(false);
    expect(sync.refused({ status: 500 })).toBe(false);
  });

  it('a catch-up asked for during a burst is not lost', async () => {
    const time = clock();
    const { sync, calls } = dock(time);
    sync.inboxChanged();
    sync.catchUp();
    sync.inboxChanged();
    await time.advance(pacing.DOCK_INBOX_REREAD_DELAY_MS);
    expect(calls).toEqual(['inbox', 'inbox+catchUp']);
  });

  it('the dock sends every automatic inbox request through the pacer', () => {
    const source = read(`${DOCK}/MessengerDock.jsx`);
    expect(source).toContain("import { createDockInboxSync } from './dockInboxSync.mjs';");
    expect(source, 'a realtime row never resolves directly').not.toMatch(
      /void resolve\(\s*message\.conversation_id/
    );
    expect(source, 'a catch-up never fans out directly').not.toMatch(
      /void resolve\(\s*conversation\.id,\s*true\s*\)/
    );
    expect(source).toMatch(/inboxSync\.current\.incoming\(message\.conversation_id\)/);
    expect(source).toMatch(/inboxSync\.current\.peerNotice\(message\)/);
    expect(source, 'the list is read only by the pacer').toMatch(
      /readInbox: \(catchUp\) => readInboxRef\.current\(catchUp\)/
    );
    expect(source.match(/readInboxRef\.current\(/g)).toHaveLength(1);
    expect(source, 'the chats announce reads through the echo guard').toMatch(
      /services=\{chatServices\}/
    );
    expect(source).not.toMatch(/services=\{services\}/);
    expect(source, 'a refused automatic read is waited out, not shown').toMatch(
      /if \(!inboxSync\.current\.refused\(failure\)\) setInboxError/
    );
  });
});

describe('an open chat re-reads and saves its read receipt at its own pace', () => {
  it('a hundred message rows in a minute cost one chat at most its share of the budget', async () => {
    const time = clock();
    const reads = createDockMessageReads(time);
    let loads = 0;
    for (let i = 0; i < 100; i++) {
      reads.schedule('me:chat', async () => void loads++);
      await time.advance(600);
    }
    await time.advance(pacing.DOCK_MESSAGE_REREAD_DELAY_MS);
    expect(loads).toBeGreaterThan(1);
    expect(loads).toBeLessThanOrEqual(60_000 / pacing.DOCK_MESSAGE_REREAD_DELAY_MS + 2);
    expect(loads).toBeLessThanOrEqual(pacing.DOCK_MESSAGE_READS_PER_MINUTE);
  });

  it('four busy chats together never save more read receipts than half the cap', async () => {
    const time = clock();
    const saves = createDockReadSaves(time);
    let saved = 0;
    const last = new Map<string, number>();
    for (let i = 0; i < 239; i++) {
      const chat = `me:chat-${i % 4}`;
      saves.schedule(chat, async () => {
        saved += 1;
        last.set(chat, i);
      });
      await time.advance(250);
    }
    expect(saved).toBeLessThanOrEqual(pacing.DOCK_READ_SAVES_PER_MINUTE);
    expect(saved).toBeLessThanOrEqual(pacing.WORLD_HUB_WRITES_PER_MINUTE / 2);
    // The newest position of every chat is saved in the end.
    await time.advance(120_000);
    expect(last.size).toBe(4);
  });

  it('a refused read receipt is not sent again inside the minute that refused it', async () => {
    expect(isRetryableReadFailure({ status: 429 })).toBe(false);
    expect(isRetryableReadFailure({ status: 503 })).toBe(true);
    expect(isRetryableReadFailure({})).toBe(true);
    // Every retry delay is shorter than the refused window, which is why.
    expect(Math.max(...READ_RETRY_DELAYS_MS)).toBeLessThan(60_000);
    let attempts = 0;
    const result = await persistReadWithRetry(
      async () => {
        attempts += 1;
        throw Object.assign(new Error('Too many requests'), { status: 429, retryAfter: 30 });
      },
      { wait: async () => {} }
    );
    expect(attempts).toBe(1);
    expect(result.ok).toBe(false);
    expect(retryAfterMs(result.error)).toBe(30_000);
  });

  it('the chat sends every automatic re-read and read receipt through the shared pacers', () => {
    const chat = read(`${DOCK}/MessengerChat.jsx`);
    expect(chat).toContain("import { dockMessageReads, dockReadSaves } from './dockChatPacing.mjs';");
    expect(chat, 'no re-read on a timer of its own').not.toMatch(/setTimeout\(\(\) => void load\(/);
    expect(chat).toMatch(/dockMessageReads\.schedule\(paceKey,/);
    expect(chat).toMatch(/dockReadSaves\.schedule\(paceKey, \(\) => saveRead\.current\(\)\)/);
    expect(chat, 'a refused re-read is waited out').toMatch(
      /dockMessageReads\.pauseFor\(retryAfterMs\(failure\)\)/
    );
    expect(chat, 'a refused read receipt is waited out').toMatch(
      /dockReadSaves\.pauseFor\(retryAfterMs\(saved\.error\)\)/
    );
    // The request helper carries the wait World Hub named.
    expect(chat).toMatch(/retryAfter: data\.retryAfter \?\? response\.headers\?\.get\?\.\('Retry-After'\)/);
    // Nothing in the dock holds one of these delays outside the pacing module.
    for (const file of ['MessengerChat.jsx', 'MessengerDock.jsx', 'dockInboxSync.mjs', 'dockChatPacing.mjs'])
      expect(read(`${DOCK}/${file}`), file).not.toMatch(/(gapMs|leadMs|maxPerWindow):\s*\d/);
  });
});

describe('the HUD asks the engine inside one budget for every open table', () => {
  afterEach(() => {
    vi.useRealTimers();
    hud.__resetPlayerHudForTests();
  });

  const VIEWER = '00000000-0000-4000-8000-000000000001';
  const tables = (count: number) =>
    Array.from({ length: count }, (_, i) => `00000000-0000-4000-8000-0000000001${10 + i}`);
  const engine = (status = 404) => {
    const asked: string[] = [];
    hud.__resetPlayerHudForTests({
      getToken: async () => 'token',
      baseUrl: 'https://engine.test',
      fetchImpl: (async (url: RequestInfo | URL) => {
        asked.push(String(url));
        // 'Table Not Ready' is the engine's transient answer: no back-off, so every trigger asks again.
        return new Response(status === 404 ? 'Table Not Ready' : 'Too Many Requests', { status });
      }) as typeof fetch,
    });
    return asked;
  };

  it('the client numbers are the engine numbers', () => {
    // COMPUTED, NOT TYPED (2026-12-21). The engine's cap is the shared budget: the client's automatic pace
    // plus the room for the viewer's taps, written once in server/src/shared/playerHudRequestBudget.ts.
    // Before this the engine typed 60 and this test compared two typed numbers, so both could be edited
    // together to anything. A number typed into the handler again, or a client that stops importing the
    // shared file, fails here.
    const server = read('server/src/handlers/playerHud.ts');
    expect(server).toMatch(
      /export const PLAYER_HUD_RATE_LIMIT_MAX = PLAYER_HUD_ENGINE_REQUESTS_PER_MINUTE;/
    );
    expect(server).toMatch(/export const PLAYER_HUD_RATE_LIMIT_WINDOW_MS = PLAYER_HUD_BUDGET_WINDOW_MS;/);
    expect(server).not.toMatch(/export const PLAYER_HUD_RATE_LIMIT_(MAX|WINDOW_MS) = [\d_]+;/);
    expect(server).toMatch(/from '\.\.\/shared\/playerHudRequestBudget\.js'/);
    const client = read('src/services/playerHud/PlayerHudService.ts');
    expect(client).toMatch(/from '\.\.\/\.\.\/\.\.\/server\/src\/shared\/playerHudRequestBudget'/);
    expect(client).not.toMatch(
      /export const PLAYER_HUD_(ENGINE_REQUESTS_PER_MINUTE|TABLE_READS_PER_MINUTE|BUDGET_WINDOW_MS) =/
    );
    const max = budget.PLAYER_HUD_ENGINE_REQUESTS_PER_MINUTE;
    const windowMs = budget.PLAYER_HUD_BUDGET_WINDOW_MS;
    // The derivation itself: every automatic read the client may start, plus the taps it never delays.
    expect(max).toBe(
      budget.PLAYER_HUD_TABLE_READS_PER_MINUTE + budget.PLAYER_HUD_VIEWER_TAPS_PER_MINUTE
    );
    expect(budget.PLAYER_HUD_VIEWER_TAPS_PER_MINUTE).toBeGreaterThanOrEqual(
      budget.PLAYER_HUD_TABLE_READS_PER_MINUTE / 2
    );
    // Never lowered: 60 a minute is what the engine accepted before the cap was computed.
    expect(max).toBeGreaterThanOrEqual(60);
    expect(hud.PLAYER_HUD_TABLE_READS_PER_MINUTE).toBe(budget.PLAYER_HUD_TABLE_READS_PER_MINUTE);
    expect(hud.PLAYER_HUD_ENGINE_REQUESTS_PER_MINUTE).toBe(max);
    expect(hud.PLAYER_HUD_BUDGET_WINDOW_MS).toBe(windowMs);
    const maxTables = Number(/const MAX_TABLES = (\d+);/.exec(read('src/pages/MultiTablePage.tsx'))?.[1]);
    expect(maxTables).toBeGreaterThan(1);
    // Why the per-table gap alone is not enough: every open table at the gap is past the engine's cap.
    expect((maxTables * 60_000) / hud.PLAYER_HUD_MIN_REQUEST_GAP_MS).toBeGreaterThan(max);
    // The shared budget leaves the viewer's own taps a third of the engine's minute.
    expect(hud.PLAYER_HUD_TABLE_READS_PER_MINUTE).toBeLessThanOrEqual((max * 2) / 3);
  });

  it('four tables of quick hands stay under the engine cap for the whole minute', async () => {
    vi.useFakeTimers();
    const asked = engine();
    const open = tables(4);
    for (let second = 0; second < 59; second++) {
      for (const table of open) hud.requestPlayerHudTable(VIEWER, table);
      await vi.advanceTimersByTimeAsync(1_000);
    }
    // Before the shared budget this was 80: twenty per table.
    expect(asked.length).toBeLessThanOrEqual(hud.PLAYER_HUD_TABLE_READS_PER_MINUTE);
    expect(asked.length).toBeLessThan(hud.PLAYER_HUD_ENGINE_REQUESTS_PER_MINUTE);
    // Every table was served, and the waiting ones are asked once there is room.
    for (const table of open) hud.requestPlayerHudTable(VIEWER, table);
    const before = asked.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked.length).toBeGreaterThan(before);
  });

  it('one table is as quick as it was: the per-table gap is unchanged', async () => {
    vi.useFakeTimers();
    const asked = engine();
    const [table] = tables(1);
    for (let second = 0; second < 30; second++) {
      hud.requestPlayerHudTable(VIEWER, table);
      await vi.advanceTimersByTimeAsync(1_000);
    }
    const perGap = 30_000 / hud.PLAYER_HUD_MIN_REQUEST_GAP_MS;
    expect(asked.length).toBeGreaterThanOrEqual(perGap);
    expect(asked.length).toBeLessThanOrEqual(perGap + 1);
  });

  it('after the engine says 429 nothing automatic is asked until its minute is over', async () => {
    vi.useFakeTimers();
    const asked = engine(429);
    const open = tables(4);
    hud.requestPlayerHudTable(VIEWER, open[0]);
    await vi.advanceTimersByTimeAsync(0);
    expect(asked.length).toBe(1);
    for (let second = 0; second < 59; second++) {
      for (const table of open) hud.requestPlayerHudTable(VIEWER, table);
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(asked.length).toBe(1);
    expect(hud.playerHudTableBudgetWaitMs(Date.now())).toBeGreaterThan(0);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(asked.length).toBeGreaterThan(1);
  });
});
