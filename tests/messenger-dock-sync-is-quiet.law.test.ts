// LAW (2026-12-20): the floating messenger dock is quiet, cheap and patient
// when it syncs a conversation's draft and reading position.
//
// What a person saw: "Too many requests" with a Retry button above the
// composer while they were only typing, scrolling or sending. The dock has no
// messenger API of its own; it calls World Hub's `/api/messenger/continuity`
// and `/api/messenger/send-message`, and it asked for far more than it needed:
//   1. it heard its own save notice and re-read the conversation after every
//      save;
//   2. it showed a refused automatic save as an error the person could not fix;
//   3. it saved the reading position 400 ms after every scroll;
//   4. it answered every save notice from another tab with its own re-read;
//   5. it saved the draft 600 ms after every pause in typing;
//   6. it followed every sent message with a separate save (two, in fact) that
//      emptied the draft.
// Each is pinned below by driving the dock's real continuity owner, controller
// and send operation against a fake server and a fake BroadcastChannel.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createDockContinuityOwner } from '../src/components/messenger/dock/dockContinuityOwner.mjs';
import { createContinuityController } from '../src/components/messenger/dock/messengerContinuity.mjs';
import {
  createMessengerSendOperation,
  acknowledgeMessengerSend,
  messengerOperationMessage,
  performMessengerSend,
  restoreMessengerSendOperations,
  takeClearedDraftRevision,
} from '../src/components/messenger/dock/messengerSendOperation.mjs';
import {
  DOCK_DRAFT_SAVE_DELAY_MS,
  DOCK_POSITION_SAVE_DELAY_MS,
  PEER_REREAD_DELAY_MS,
} from '../src/components/messenger/dock/continuityPacing.mjs';
import {
  CONTINUITY_SYNC_CHANNEL,
  createContinuityRelay,
} from '../src/components/messenger/dock/continuityRelay.mjs';
import { MAX_QUIET_DEFERRALS } from '../src/components/messenger/dock/continuityDeferral.mjs';

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');
const DOCK = 'src/components/messenger/dock';
const ACTOR = '00000000-0000-4000-8000-000000000001';
const CHAT = '00000000-0000-4000-8000-000000000002';
const OTHER_CHAT = '00000000-0000-4000-8000-000000000003';
const MESSAGE = '00000000-0000-4000-8000-000000000009';
const SOCIAL = { workspace: 'social' };
const settle = () => new Promise((done) => setImmediate(done));

const memory = () => {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    key: (index: number) => [...data.keys()][index],
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
    data,
  };
};

// Timers the test fires by hand, so a delay is asserted, never waited for.
const clock = () => {
  const timers: { fn: () => void; ms: number; live: boolean }[] = [];
  return {
    timers,
    setTimer: (fn: () => void, ms: number) => timers.push({ fn, ms, live: true }) - 1,
    clearTimer: (id: number) => {
      if (timers[id]) timers[id].live = false;
    },
    live: () => timers.filter((timer) => timer.live),
    async run() {
      for (const timer of timers.filter((entry) => entry.live)) {
        timer.live = false;
        timer.fn();
      }
      await settle();
      await settle();
    },
  };
};

// One account, one fake World Hub server, and a channel that behaves like
// BroadcastChannel as broadcastDock.mjs uses it: every announcement reaches
// every listener on the page, the sender's own included.
function world() {
  const listeners = new Set<{ name: string; handler: (payload: any) => void }>();
  const server: any = {
    draft: { text: '', replyToId: null, revision: 0 },
    position: { messageId: null, offset: 0, revision: 0 },
    pin: { value: false, revision: 0 },
    refuse: null,
    retryAfter: 7,
  };
  const answer = (body: any) => {
    if (body.action === 'read')
      return {
        ok: true,
        status: 200,
        body: {
          success: true,
          state: structuredClone({
            draft: server.draft,
            position: server.position,
            pin: server.pin,
          }),
          pins: [],
          saved: [],
        },
      };
    // World Hub's limiter: status 429, {error, retryAfter}, no `success`.
    if (server.refuse?.(body))
      return {
        ok: false,
        status: 429,
        body: { error: 'Too many requests', retryAfter: server.retryAfter },
      };
    const revision = server[body.field].revision;
    if (body.expectedRevision !== revision)
      return {
        ok: false,
        status: 409,
        body: {
          success: false,
          revision,
          value: server[body.field],
          error: 'Changed On Another Device',
        },
      };
    server[body.field] =
      body.field === 'pin'
        ? { value: body.value, revision: revision + 1 }
        : { ...body.value, revision: revision + 1 };
    return { ok: true, status: 200, body: { success: true, revision: revision + 1 } };
  };
  const channel = {
    broadcast: (name: string, payload: unknown) => {
      for (const entry of [...listeners])
        if (entry.name === name) entry.handler(structuredClone(payload));
    },
    listen: (name: string, handler: (payload: any) => void) => {
      const entry = { name, handler };
      listeners.add(entry);
      return () => void listeners.delete(entry);
    },
  };
  const tally = (calls: any[]) => ({
    reads: () => calls.filter((call) => call.action === 'read').length,
    writes: (field?: string) =>
      calls.filter((call) => call.action === 'write' && (!field || call.field === field)),
  });
  // A floating dock with one open chat, wired the way MessengerChat wires it.
  const dock = () => {
    const time = clock();
    const calls: any[] = [];
    const owner: any = createDockContinuityOwner({
      getIdentity: () => ACTOR,
      notify: () => {},
      setTimer: time.setTimer,
      clearTimer: time.clearTimer,
    } as any);
    const controller: any = owner.get(ACTOR, SOCIAL, {
      storage: memory(),
      broadcast: channel.broadcast,
      listen: channel.listen,
      request: async (body: any) => {
        calls.push(body);
        return answer(body);
      },
    });
    const close = owner.subscribe(controller, CHAT);
    return { owner, controller, calls, time, close, ...tally(calls) };
  };
  // World Hub's messenger in another tab on the same origin: its own
  // controller, announcing with its own origin stamp (today's World Hub) or
  // with none (a build from before the stamp existed).
  const hubTab = ({ stamped }: { stamped: boolean }) => {
    const calls: any[] = [];
    const controller: any = createContinuityController({
      actorId: ACTOR,
      workspace: SOCIAL,
      storage: memory(),
      committed: (conversationId: string, receipt: any) =>
        channel.broadcast(CONTINUITY_SYNC_CHANNEL, {
          actorId: ACTOR,
          conversationId,
          workspace: SOCIAL,
          ...(stamped ? { origin: 'world-hub-tab' } : {}),
          receipt: { field: receipt.field, revision: receipt.revision },
        }),
      request: async (body: any) => {
        calls.push(body);
        return answer(body);
      },
    } as any);
    const save = async (text: string) => {
      controller.edit(CHAT, 'draft', { text, replyToId: null });
      await controller.write(CHAT, 'draft');
    };
    return { controller, calls, save, ...tally(calls) };
  };
  return { server, channel, dock, hubTab };
}

describe('1. a dock never re-reads in answer to its own save', () => {
  it('saves once, re-reads nothing, and every other surface answers once', async () => {
    const { dock } = world();
    const mine = dock();
    const otherTab = dock();
    mine.owner.edit(mine.controller, CHAT, 'draft', { text: 'Hello', replyToId: null });
    await mine.time.run();
    expect(mine.writes('draft')).toHaveLength(1);
    expect(mine.reads(), 'the dock re-read the conversation after its own save').toBe(0);
    expect(mine.time.live(), 'and no re-read is waiting either').toHaveLength(0);
    await otherTab.time.run();
    expect(otherTab.reads()).toBe(1);
    expect(otherTab.controller.state(CHAT).draft.text).toBe('Hello');
  });

  it('still hears a World Hub tab, with an origin stamp or without one', async () => {
    for (const stamped of [true, false]) {
      const { dock, hubTab } = world();
      const mine = dock();
      const hub = hubTab({ stamped });
      await hub.save('Written In World Hub');
      await mine.time.run();
      expect(mine.reads(), `stamped=${stamped}`).toBe(1);
      expect(mine.controller.state(CHAT).draft.text).toBe('Written In World Hub');
    }
  });

  it('ignores another account and another conversation', async () => {
    const { dock, channel } = world();
    const mine = dock();
    const notice = { workspace: SOCIAL, origin: 'peer', receipt: { field: 'draft', revision: 4 } };
    channel.broadcast(CONTINUITY_SYNC_CHANNEL, {
      ...notice,
      actorId: '00000000-0000-4000-8000-0000000000ff',
      conversationId: CHAT,
    });
    channel.broadcast(CONTINUITY_SYNC_CHANNEL, {
      ...notice,
      actorId: ACTOR,
      conversationId: OTHER_CHAT,
    });
    await mine.time.run();
    expect(mine.reads()).toBe(0);
  });

  it('announces on the channel World Hub listens on, in the shape World Hub reads', async () => {
    const { dock, channel } = world();
    const heard: any[] = [];
    channel.listen('smarter_poker_continuity_sync', (event) => heard.push(event));
    const mine = dock();
    mine.owner.edit(mine.controller, CHAT, 'draft', { text: 'Hello', replyToId: null });
    await mine.time.run();
    expect(heard).toHaveLength(1);
    expect(heard[0]).toMatchObject({
      actorId: ACTOR,
      conversationId: CHAT,
      workspace: SOCIAL,
      receipt: { field: 'draft', revision: 1 },
    });
    expect(typeof heard[0].origin).toBe('string');
    expect(JSON.stringify(heard[0]), 'a notice never carries the draft').not.toContain('Hello');
  });

  it('the chat reaches the channel only through the owner', () => {
    const chat = read(`${DOCK}/MessengerChat.jsx`);
    expect(chat).not.toContain('smarter_poker_continuity_sync');
    expect(chat).toContain('broadcast: services.broadcastSync,');
    expect(chat).toContain('listen: services.listenBroadcast,');
    expect(chat).toContain('const stop = continuityOwner.subscribe(continuity, id);');
    expect(read(`${DOCK}/MessengerDock.jsx`)).not.toContain('smarter_poker_continuity_sync');
  });
});

describe('2. a refused automatic save is quiet and is sent again later', () => {
  it("shows nothing, waits the server's own Retry-After, then saves", async () => {
    const { dock, server } = world();
    const mine = dock();
    server.refuse = (body: any) => body.field === 'draft';
    mine.owner.edit(mine.controller, CHAT, 'draft', {
      text: 'Kept On The Device',
      replyToId: null,
    });
    await mine.time.run();
    expect(mine.writes('draft')).toHaveLength(1);
    expect(
      mine.owner.needsAttention(mine.controller, CHAT),
      'the dock showed "Conversation Sync Needs Attention" for a refused autosave'
    ).toBe(false);
    expect(
      mine.time.live().map((timer) => timer.ms),
      'sent again after the wait the server asked for, not inside the same window'
    ).toEqual([7000]);
    expect(mine.controller.state(CHAT).draft.text).toBe('Kept On The Device');
    server.refuse = null;
    await mine.time.run();
    expect(mine.writes('draft')).toHaveLength(2);
    expect(server.draft.text).toBe('Kept On The Device');
    expect(mine.controller.errors.size).toBe(0);
    expect(mine.time.live()).toHaveLength(0);
  });

  it('a refused reading-position save is quiet too', async () => {
    const { dock, server } = world();
    const mine = dock();
    server.refuse = (body: any) => body.field === 'position';
    mine.owner.edit(mine.controller, CHAT, 'position', { messageId: MESSAGE, offset: 12 });
    mine.owner.flush(mine.controller, CHAT);
    await settle();
    expect(mine.writes('position')).toHaveLength(1);
    expect(mine.owner.needsAttention(mine.controller, CHAT)).toBe(false);
    expect(mine.time.live().map((timer) => timer.ms)).toEqual([7000]);
  });

  it(`is bounded: after ${MAX_QUIET_DEFERRALS} refusals in a row it is shown and no longer resent`, async () => {
    const { dock, server } = world();
    const mine = dock();
    server.refuse = (body: any) => body.field === 'draft';
    mine.owner.edit(mine.controller, CHAT, 'draft', { text: 'Still Refused', replyToId: null });
    for (let refusal = 1; refusal <= MAX_QUIET_DEFERRALS; refusal++) {
      await mine.time.run();
      expect(mine.owner.needsAttention(mine.controller, CHAT), `refusal ${refusal}`).toBe(false);
    }
    await mine.time.run();
    expect(mine.writes('draft')).toHaveLength(MAX_QUIET_DEFERRALS + 1);
    expect(mine.owner.needsAttention(mine.controller, CHAT)).toBe(true);
    expect(mine.time.live()).toHaveLength(0);
    expect(MAX_QUIET_DEFERRALS).toBe(5);
  });

  it('a missing or absurd Retry-After can neither stall nor hammer', async () => {
    for (const [retryAfter, waitMs] of [
      [undefined, 5000],
      [0, 2000],
      [100000, 60000],
    ] as const) {
      const { dock, server } = world();
      const mine = dock();
      server.retryAfter = retryAfter;
      server.refuse = () => true;
      mine.owner.edit(mine.controller, CHAT, 'draft', { text: 'Hello', replyToId: null });
      await mine.time.run();
      expect(mine.time.live().map((timer) => timer.ms)).toEqual([waitMs]);
    }
  });

  it('a refused hand-made change (pin, saved message) is shown at once', async () => {
    const { dock, server } = world();
    const pinned = dock();
    server.refuse = () => true;
    await pinned.controller.write(CHAT, 'pin', true);
    expect(pinned.owner.needsAttention(pinned.controller, CHAT)).toBe(true);
    expect(pinned.time.live(), 'and is never resent on its own').toHaveLength(0);
    const saved = dock();
    await saved.controller.write(CHAT, 'saved', { messageId: MESSAGE, saved: true });
    expect(saved.owner.needsAttention(saved.controller, CHAT)).toBe(true);
    expect(saved.time.live()).toHaveLength(0);
  });

  it('any other failed automatic save is still shown', async () => {
    const owner: any = createDockContinuityOwner({ getIdentity: () => ACTOR, notify: () => {} });
    const controller: any = owner.get(ACTOR, SOCIAL, {
      storage: memory(),
      request: async () => ({ ok: false, status: 503, body: { success: false, error: 'Down' } }),
    });
    controller.edit(CHAT, 'draft', { text: 'Hello', replyToId: null });
    await controller.write(CHAT, 'draft');
    expect(owner.needsAttention(controller, CHAT)).toBe(true);
  });

  it('the strip in the chat asks the owner', () => {
    const chat = read(`${DOCK}/MessengerChat.jsx`);
    expect(chat).toContain('{continuityOwner.needsAttention(continuity, id) && (');
    expect(chat).not.toMatch(/continuity\.errors\.values\(\)/);
  });
});

describe('3. the reading position is saved on leaving only', () => {
  it('scrolling starts no timer and sends nothing; leaving saves once', async () => {
    const { dock, server } = world();
    const mine = dock();
    for (let offset = 1; offset <= 25; offset++)
      mine.owner.edit(mine.controller, CHAT, 'position', { messageId: MESSAGE, offset });
    await settle();
    expect(mine.time.timers, 'a timer ran while the person was scrolling').toHaveLength(0);
    expect(mine.writes()).toHaveLength(0);
    expect(
      mine.controller.state(CHAT).position.offset,
      'the position is on the device at once'
    ).toBe(25);
    mine.owner.flush(mine.controller, CHAT);
    await settle();
    expect(mine.writes('position')).toHaveLength(1);
    expect(server.position.offset).toBe(25);
    mine.owner.flush(mine.controller, CHAT);
    await settle();
    expect(mine.writes(), 'leaving twice saves once').toHaveLength(1);
  });

  it('leaving also sends a draft that was still waiting, and nothing that was not', async () => {
    const { dock, server } = world();
    const mine = dock();
    mine.owner.flush(mine.controller, CHAT);
    await settle();
    expect(mine.writes(), 'closing an untouched chat sends no save').toHaveLength(0);
    mine.owner.edit(mine.controller, CHAT, 'draft', { text: 'Last Words', replyToId: null });
    mine.owner.flush(mine.controller, CHAT);
    await settle();
    expect(server.draft.text).toBe('Last Words');
    expect(mine.time.live(), 'the pending timer was withdrawn').toHaveLength(0);
  });

  it('the chat flushes on every way of leaving and holds no timer of its own', () => {
    const chat = read(`${DOCK}/MessengerChat.jsx`);
    expect(chat).toContain('const leaving = () => continuityOwner.flush(continuity, id);');
    expect(chat, 'hiding the tab').toMatch(
      /if \(document\.visibilityState === 'hidden'\) \{\s*leaving\(\);\s*return;\s*\}/
    );
    expect(chat, 'leaving the page').toContain("window.addEventListener('pagehide', leaving);");
    expect(chat).toContain("window.removeEventListener('pagehide', leaving);");
    expect(chat, 'closing or minimising the chat').toMatch(
      /return \(\) => \{\s*\/\/ Closing or minimising the chat\.\s*leaving\(\);/
    );
    expect(chat).not.toMatch(/positionTimer|draftTimer/);
    expect(chat, 'no save on a timer inside the chat').not.toMatch(
      /setTimeout\([^)]*continuity\.write/
    );
    expect(chat).toMatch(/continuityOwner\.edit\(continuity, id, 'position', \{/);
    expect(chat).not.toMatch(/continuity\.edit\(id, 'position'/);
  });
});

describe('4. peer save notices are answered with one re-read per conversation', () => {
  it('ten quick saves in another tab cost an open dock chat one re-read', async () => {
    const { dock, hubTab } = world();
    const mine = dock();
    const hub = hubTab({ stamped: true });
    for (let n = 1; n <= 10; n++) await hub.save(`Draft ${n}`);
    await settle();
    expect(mine.reads()).toBe(0);
    expect(
      mine.time.live().map((timer) => timer.ms),
      'one held re-read, not ten'
    ).toEqual([PEER_REREAD_DELAY_MS]);
    await mine.time.run();
    expect(mine.reads()).toBe(1);
    expect(mine.controller.state(CHAT).draft.text).toBe('Draft 10');
    expect(PEER_REREAD_DELAY_MS).toBe(750);
  });

  it('a "saved message" notice is never delayed, and closing cancels a held re-read', () => {
    const time = clock();
    const listeners: ((event: any) => void)[] = [];
    const relay = createContinuityRelay({
      actorId: ACTOR,
      workspace: SOCIAL,
      origin: 'me',
      rereadDelayMs: PEER_REREAD_DELAY_MS,
      broadcast: () => {},
      listen: (_name: string, handler: (event: any) => void) => {
        listeners.push(handler);
        return () => {};
      },
      setTimer: time.setTimer,
      clearTimer: time.clearTimer,
    } as any);
    const heard: unknown[] = [];
    const stop = relay.subscribe((id: string, receipt: any) =>
      heard.push([id, receipt.field, receipt.revision])
    );
    const say = (conversationId: string, field: string, revision: number) =>
      listeners[0]({
        actorId: ACTOR,
        origin: 'peer',
        conversationId,
        workspace: SOCIAL,
        receipt: { field, revision },
      });
    for (let revision = 1; revision <= 10; revision++) say(CHAT, 'draft', revision);
    say(OTHER_CHAT, 'position', 3);
    say(CHAT, 'saved', 7);
    expect(heard).toEqual([[CHAT, 'saved', 7]]);
    expect(time.timers.map((timer) => timer.ms)).toEqual([
      PEER_REREAD_DELAY_MS,
      PEER_REREAD_DELAY_MS,
    ]);
    time.timers.forEach((timer) => timer.fn());
    expect(heard).toEqual([
      [CHAT, 'saved', 7],
      [CHAT, 'draft', 10],
      [OTHER_CHAT, 'position', 3],
    ]);
    say(CHAT, 'draft', 11);
    stop();
    expect(time.timers.at(-1)?.live).toBe(false);
  });
});

describe('5. a draft is saved 1.5 s after typing pauses', () => {
  it('each keystroke restarts one timer and a burst of typing is one save', async () => {
    const { dock, server } = world();
    const mine = dock();
    for (const text of ['H', 'He', 'Hel', 'Hell', 'Hello'])
      mine.owner.edit(mine.controller, CHAT, 'draft', { text, replyToId: null });
    expect(mine.time.live().map((timer) => timer.ms)).toEqual([DOCK_DRAFT_SAVE_DELAY_MS]);
    expect(mine.writes(), 'nothing is sent while the person is typing').toHaveLength(0);
    await mine.time.run();
    expect(mine.writes('draft').map((call) => call.value.text)).toEqual(['Hello']);
    expect(server.draft.text).toBe('Hello');
  });

  it('every delay lives in continuityPacing.mjs, which names its server-side counterpart', () => {
    expect(DOCK_DRAFT_SAVE_DELAY_MS).toBe(1500);
    expect(DOCK_POSITION_SAVE_DELAY_MS, 'the reading position has no timer').toBeNull();
    // World Hub's caps are computed from a 600 ms draft save and a 400 ms
    // position save. This dock must never be faster than that.
    expect(DOCK_DRAFT_SAVE_DELAY_MS).toBeGreaterThanOrEqual(600);
    const pacing = read(`${DOCK}/continuityPacing.mjs`);
    expect(pacing).toContain('src/lib/messenger/continuityBudget.mjs');
    const chat = read(`${DOCK}/MessengerChat.jsx`);
    expect(chat).toMatch(
      /const editDraft = \(text\) => \{[^}]*continuityOwner\.edit\(continuity, id, 'draft', \{/
    );
    const owner = read(`${DOCK}/dockContinuityOwner.mjs`);
    expect(owner).toContain("from './continuityPacing.mjs';");
    expect(owner, 'no save or re-read delay outside the pacing module').not.toMatch(
      /\b(?:1500|750|600|400)\b/
    );
  });
});

describe('6. sending a message clears its draft as part of the send', () => {
  // The chat's `attempt`, with the same calls in the same order.
  const sendFromChat = async (
    mine: any,
    operation: any,
    captured: any,
    respond: (wire: any) => any,
    during: () => void = () => {}
  ) => {
    const wires: any[] = [];
    const storage = memory();
    const ticket =
      captured && !operation.inFlight && !operation.receipt
        ? mine.owner.beginSend(mine.controller, CHAT, captured)
        : null;
    await performMessengerSend(operation, {
      storage,
      currentActor: () => ACTOR,
      draftRevision: ticket?.revision,
      changed: () => {},
      send: async (body: string) => {
        wires.push(JSON.parse(body));
        during();
        const result = respond(wires.at(-1));
        return { ok: result.ok !== false, json: async () => result };
      },
    } as any);
    mine.owner.endSend(mine.controller, CHAT, ticket, captured, {
      sent: Boolean(operation.receipt),
      clearedRevision: ticket ? takeClearedDraftRevision(operation) : null,
    });
    await settle();
    return { wires, storage, ticket };
  };
  const MSG = '00000000-0000-4000-8000-0000000000aa';
  const operationFor = (content: string) =>
    createMessengerSendOperation({ actorId: ACTOR, conversationId: CHAT, content });
  const typed = async (mine: any, text: string, { saved = true } = {}) => {
    mine.owner.edit(mine.controller, CHAT, 'draft', { text, replyToId: null });
    if (saved) await mine.time.run();
    return mine.controller.state(CHAT).draft;
  };
  // World Hub's new route: clears the draft at the revision it was given.
  const newServer = (server: any) => (wire: any) => {
    const cleared = wire.expectedDraftRevision === server.draft.revision;
    if (cleared) server.draft = { text: '', replyToId: null, revision: server.draft.revision + 1 };
    return {
      success: true,
      msgId: MSG,
      requestId: wire.requestId,
      replayed: false,
      ...(cleared ? { draftRevision: server.draft.revision } : {}),
    };
  };
  // The route that is live today: it ignores the extra field.
  const oldServer = (wire: any) => ({
    success: true,
    msgId: MSG,
    requestId: wire.requestId,
    replayed: false,
  });

  it('new server: the revision goes with the send and no save follows it', async () => {
    const { dock, server } = world();
    const mine = dock();
    const otherTab = dock();
    const captured = await typed(mine, 'Hello');
    await otherTab.time.run();
    mine.calls.length = 0;
    otherTab.calls.length = 0;
    const operation = operationFor('Hello');
    const { wires } = await sendFromChat(mine, operation, captured, newServer(server));
    expect(wires).toHaveLength(1);
    expect(wires[0].expectedDraftRevision).toBe(1);
    expect(mine.calls, 'a sent message was followed by a continuity request').toEqual([]);
    expect(mine.time.live()).toHaveLength(0);
    expect(mine.controller.state(CHAT).draft).toMatchObject({
      text: '',
      replyToId: null,
      revision: 2,
      dirty: false,
    });
    // Other surfaces are told, through the same path as a save.
    await otherTab.time.run();
    expect(otherTab.reads()).toBe(1);
    expect(otherTab.controller.state(CHAT).draft.text).toBe('');
    // The next draft is saved against the revision the send returned.
    await typed(mine, 'Next');
    expect(mine.writes('draft').map((call) => [call.expectedRevision, call.value.text])).toEqual([
      [2, 'Next'],
    ]);
    expect(mine.controller.errors.size).toBe(0);
  });

  it('old server (no draftRevision in the answer): cleared the old way, with exactly one save', async () => {
    const { dock, server } = world();
    const mine = dock();
    const captured = await typed(mine, 'Hello');
    mine.calls.length = 0;
    const { wires } = await sendFromChat(mine, operationFor('Hello'), captured, oldServer);
    expect(wires[0].expectedDraftRevision, 'the extra field is sent and ignored').toBe(1);
    await mine.time.run();
    expect(mine.writes('draft').map((call) => [call.expectedRevision, call.value.text])).toEqual([
      [1, ''],
    ]);
    expect(mine.reads()).toBe(0);
    expect([server.draft.text, server.draft.revision]).toEqual(['', 2]);
    expect(mine.controller.state(CHAT).draft).toMatchObject({ text: '', dirty: false });
    expect(mine.owner.needsAttention(mine.controller, CHAT)).toBe(false);
  });

  it('a replayed send, a conflict and a malformed revision all fall back to one clearing save', async () => {
    for (const answer of [
      (wire: any) => ({ ...oldServer(wire), replayed: true, draftRevision: 2 }),
      (wire: any) => ({ ...oldServer(wire), draftRevision: 'two' }),
      (wire: any) => ({ ...oldServer(wire), draftRevision: -1 }),
      (wire: any) => ({ ...oldServer(wire), draftRevision: null }),
    ]) {
      const { dock, server } = world();
      const mine = dock();
      const captured = await typed(mine, 'Hello');
      mine.calls.length = 0;
      await sendFromChat(mine, operationFor('Hello'), captured, answer);
      await mine.time.run();
      expect(mine.writes('draft').map((call) => call.value.text)).toEqual(['']);
      expect(server.draft.text).toBe('');
    }
  });

  it('text typed after pressing send is never cleared, on either server', async () => {
    for (const kind of ['new', 'old'] as const) {
      const { dock, server } = world();
      const mine = dock();
      const captured = await typed(mine, 'Hello');
      mine.calls.length = 0;
      await sendFromChat(
        mine,
        operationFor('Hello'),
        captured,
        kind === 'new' ? newServer(server) : oldServer,
        () =>
          mine.owner.edit(mine.controller, CHAT, 'draft', {
            text: 'Typed While Sending',
            replyToId: null,
          })
      );
      expect(mine.controller.state(CHAT).draft.text, kind).toBe('Typed While Sending');
      expect(mine.controller.state(CHAT).draft.dirty, kind).toBe(true);
      await mine.time.run();
      expect(server.draft.text, kind).toBe('Typed While Sending');
      expect(
        mine.writes('draft').map((call) => call.value.text),
        kind
      ).toEqual(['Typed While Sending']);
      expect(mine.controller.errors.size, kind).toBe(0);
    }
  });

  it('text typed while a send is on its way is not saved until the send has settled', async () => {
    const { dock, server } = world();
    const mine = dock();
    const captured = await typed(mine, 'Hello');
    mine.calls.length = 0;
    let waiting: number[] = [];
    await sendFromChat(mine, operationFor('Hello'), captured, newServer(server), () => {
      mine.owner.edit(mine.controller, CHAT, 'draft', { text: 'More', replyToId: null });
      waiting = mine.time.live().map((timer) => timer.ms);
    });
    expect(waiting, 'a draft save was started against a revision the send replaces').toEqual([]);
    expect(mine.time.live().map((timer) => timer.ms)).toEqual([DOCK_DRAFT_SAVE_DELAY_MS]);
    await mine.time.run();
    expect(mine.writes('draft').map((call) => [call.expectedRevision, call.value.text])).toEqual([
      [2, 'More'],
    ]);
    expect(mine.controller.state(CHAT).draft.conflict).toBeFalsy();
  });

  it('a send that fails keeps the text and puts the withdrawn draft save back', async () => {
    const { dock, server } = world();
    const mine = dock();
    const captured = await typed(mine, 'Not Sent Yet', { saved: false });
    const operation = operationFor('Not Sent Yet');
    const { ticket } = await sendFromChat(mine, operation, captured, () => ({
      ok: false,
      success: false,
      error: 'Messages Are Unavailable',
    }));
    expect(ticket.revision).toBe(0);
    expect(operation.status).toBe('failed');
    expect(mine.controller.state(CHAT).draft.text).toBe('Not Sent Yet');
    expect(mine.time.live().map((timer) => timer.ms)).toEqual([DOCK_DRAFT_SAVE_DELAY_MS]);
    await mine.time.run();
    expect(server.draft.text).toBe('Not Sent Yet');
  });

  it('no revision goes with the send while a draft save is on its way or the draft is in conflict', async () => {
    const { dock } = world();
    const mine = dock();
    mine.owner.edit(mine.controller, CHAT, 'draft', { text: 'Saving', replyToId: null });
    const saving = mine.controller.write(CHAT, 'draft');
    expect(
      mine.owner.beginSend(mine.controller, CHAT, mine.controller.state(CHAT).draft)
    ).toBeNull();
    await saving;
    mine.controller.state(CHAT).draft.conflict = true;
    expect(
      mine.owner.beginSend(mine.controller, CHAT, mine.controller.state(CHAT).draft)
    ).toBeNull();
  });

  it('a stored send record is the same record older and newer builds write and read', async () => {
    const { dock, server } = world();
    const mine = dock();
    const captured = await typed(mine, 'Hello');
    const operation = operationFor('Hello');
    let stored: any = null;
    const storage = memory();
    await performMessengerSend(operation, {
      storage,
      currentActor: () => ACTOR,
      draftRevision: mine.owner.beginSend(mine.controller, CHAT, captured).revision,
      changed: () => {},
      send: async (body: string) => {
        stored = JSON.parse([...storage.data.values()][0]);
        expect(JSON.parse(body).expectedDraftRevision).toBe(1);
        return { ok: false, json: async () => ({ success: false, error: 'Offline' }) };
      },
    } as any);
    // What this build wrote is exactly what the build before it wrote.
    expect(Object.keys(stored).sort()).toEqual(
      ['actorId', 'body', 'conversationId', 'createdAt', 'profile', 'requestId'].sort()
    );
    expect(Object.keys(JSON.parse(stored.body)).sort()).toEqual(
      ['content', 'conversationId', 'media_metadata', 'message_type', 'requestId'].sort()
    );
    expect(JSON.stringify(stored)).not.toContain('expectedDraftRevision');
    // And a record from either build is restored and retried without one.
    const [restored] = restoreMessengerSendOperations(storage, ACTOR);
    expect(restored.requestId).toBe(operation.requestId);
    const wires: any[] = [];
    await performMessengerSend(restored, {
      storage,
      currentActor: () => ACTOR,
      changed: () => {},
      send: async (body: string) => {
        wires.push(JSON.parse(body));
        return { ok: true, json: async () => newServer(server)(wires[0]) };
      },
    } as any);
    expect(wires[0]).not.toHaveProperty('expectedDraftRevision');
    expect(takeClearedDraftRevision(restored)).toBeNull();
    expect(server.draft.text, 'a retry never clears a draft').toBe('Hello');
  });

  it.each([400, 403, 404, 409, 413])(
    'keeps a readable %i refusal without offering another send, even after a reload',
    async (status) => {
      const operation = operationFor('Original text');
      const storage = memory();
      let attempts = 0;
      const deps = {
        storage,
        currentActor: () => ACTOR,
        changed: () => {},
        send: async () => {
          attempts++;
          return {
            ok: false,
            status,
            json: async () => ({
              success: false,
              code: status === 409 ? 'already_welcomed' : undefined,
              error: 'internal detail',
            }),
          };
        },
      };
      await performMessengerSend(operation, deps as any);
      const [saved] = restoreMessengerSendOperations(storage, ACTOR);
      expect(saved.body).toBe(operation.body);
      expect(saved.refusal).toBe(status);
      const row = messengerOperationMessage(saved);
      expect(row.sendProblem).toBeTruthy();
      expect(row.sendProblem).not.toMatch(/retry|internal detail/i);
      if (status === 409) expect(row.sendProblem).toMatch(/already been welcomed/i);
      expect(restoreMessengerSendOperations(storage, OTHER_CHAT)).toEqual([]);
      await performMessengerSend(saved, deps as any);
      await performMessengerSend(operation, deps as any);
      expect(attempts).toBe(1);
      expect(acknowledgeMessengerSend(saved, { ...row, id: MESSAGE }, storage)).toBe(true);
      expect(storage.length).toBe(0);
    }
  );

  it('a stale tab cannot erase a refusal from the Hub by submitting its old operation', async () => {
    const storage = memory();
    const operation = operationFor('Welcome');
    const { actorId, requestId, conversationId, createdAt, profile, body } = operation;
    const key = `sp-messenger-send-v1:${actorId}:${requestId}`;
    const original = { actorId, requestId, conversationId, createdAt, profile, body };
    storage.setItem(key, JSON.stringify(original));
    const [stale] = restoreMessengerSendOperations(storage, ACTOR);
    const refused = { ...original, refusal: 409, alreadyWelcomed: true };
    storage.setItem(key, JSON.stringify(refused));
    let attempts = 0;
    let problem = '';
    await performMessengerSend(stale, {
      storage,
      currentActor: () => ACTOR,
      changed: (op: any) => {
        problem = messengerOperationMessage(op).sendProblem;
      },
      send: async () => {
        attempts++;
      },
    } as any);
    expect(attempts).toBe(0);
    expect(problem).toMatch(/already been welcomed/i);
    expect(storage.getItem(key)).toBe(JSON.stringify(refused));
  });

  it('an unknown outcome remains retryable using the original identity', async () => {
    for (const status of [404, 429, 503]) {
      const storage = memory();
      const operation = operationFor('Original text');
      const bodies: string[] = [];
      const deps = {
        storage,
        currentActor: () => ACTOR,
        changed: () => {},
        send: async (body: string) => {
          bodies.push(body);
          return {
            ok: false,
            status,
            json: async () => (status === 404 ? {} : { success: false }),
          };
        },
      };
      await performMessengerSend(operation, deps as any);
      const [saved] = restoreMessengerSendOperations(storage, ACTOR);
      expect(messengerOperationMessage(saved).sendProblem).toBeUndefined();
      await performMessengerSend(saved, deps as any);
      expect(bodies).toEqual([operation.body, operation.body]);
    }
    const chat = read(`${DOCK}/MessengerChat.jsx`);
    expect(chat).toMatch(
      /message\.sendProblem\s*\?\s*\(\s*(?:<>\s*)?<span role="alert">\{message\.sendProblem\}/
    );
  });

  it('the chat sends through the owner and never clears on its own', () => {
    const chat = read(`${DOCK}/MessengerChat.jsx`);
    expect(chat).toMatch(
      /capturedDraft && !operation\.inFlight && !operation\.receipt\s*\? continuityOwner\.beginSend\(continuity, id, capturedDraft\)\s*: null;/
    );
    expect(chat).toContain('draftRevision: ticket?.revision,');
    expect(chat).toMatch(
      /continuityOwner\.endSend\(continuity, id, ticket, capturedDraft, \{\s*sent: Boolean\(operation\.receipt\),\s*clearedRevision: ticket \? takeClearedDraftRevision\(operation\) : null,\s*\}\);/
    );
    expect(chat).toContain(
      'continuityOwner.endSend(continuity, id, ticket, capturedDraft, { sent: false });'
    );
    expect(chat).not.toContain('clearDraftIfUnchanged');
  });
});
