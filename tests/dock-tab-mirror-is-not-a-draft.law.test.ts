// LAW: a draft another tab is typing is shown here, never kept here as this
// page's own draft; and a sent message never comes back as one.
// MSGR-TAB-MIRROR-IS-NOT-A-DRAFT-1
//
// 2026-12-21: a stray letter ("y", the first letter of a message just sent)
// kept appearing in the messenger composer and came back after it was deleted.
// Every messenger surface on smarter.poker keeps the draft in the browser so
// the others can show it. A tab that only watched copied the record with its
// "unsaved" flag, so it took the other tab's first letter as its own typing,
// refused every later letter as a clash, outlived the send that cleared the
// draft, and wrote the letter back to the browser.
//
// Each case drives the dock's real controller in several "tabs" over one
// browser store whose writes raise "storage" in every OTHER tab, against a
// server that keeps one draft with a revision.
//
// THE SAME CODE LIVES IN TWO REPOSITORIES. World Hub and Club Arena are one
// origin and share the stored record, so a tab of either can undo the other's
// fix. The World Hub files are `src/lib/messengerContinuity.mjs` and
// `src/components/messenger/dock/messengerContinuity.mjs`; their law is
// `__tests__/messenger-tab-mirror-is-not-a-draft.law.test.mjs`.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as continuityModule from '../src/components/messenger/dock/messengerContinuity.mjs';
import { createDockContinuityOwner } from '../src/components/messenger/dock/dockContinuityOwner.mjs';
import { beginSentDraft, settleSentDraft } from '../src/components/messenger/dock/sentDraft.mjs';

const { CONTINUITY_PREFIX, createContinuityController, readLocalContinuity } = continuityModule;
const DOCK = 'src/components/messenger/dock';
const source = (file: string) => readFileSync(resolve(process.cwd(), DOCK, file), 'utf8');
const ACTOR = '11111111-1111-4111-8111-111111111111';
const CHAT = '22222222-2222-4222-8222-222222222222';
const ROW = '33333333-3333-4333-8333-333333333333';
const KEY = `${CONTINUITY_PREFIX}${ACTOR}:${CHAT}`;
const MESSAGE = 'you can get cashed out';

function world({ lateEvents = false } = {}) {
  const data = new Map<string, string>();
  const tabs: any[] = [];
  const queue: (() => void)[] = [];
  const raise = (self: any) => {
    for (const tab of tabs) {
      if (tab === self) continue;
      if (lateEvents) queue.push(() => tab.c.acceptLocal(CHAT));
      else tab.c.acceptLocal(CHAT);
    }
  };
  const storageFor = (self: any) => ({
    get length() {
      return data.size;
    },
    key: (index: number) => [...data.keys()][index] ?? null,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, String(value));
      raise(self);
    },
    removeItem: (key: string) => {
      if (data.delete(key)) raise(self);
    },
  });
  const server = { text: '', replyToId: null as string | null, revision: 9 };
  const request = async (body: any) => {
    if (body.action === 'read')
      return {
        ok: true,
        status: 200,
        body: {
          success: true,
          state: {
            draft: { ...server },
            pin: { value: false, revision: 0 },
            position: { messageId: null, offset: 0, revision: 0 },
          },
        },
      };
    const value = () => ({ text: server.text, replyToId: null });
    const same = server.text === body.value.text;
    if (!same && server.revision !== body.expectedRevision)
      return {
        ok: false,
        status: 409,
        body: { success: false, revision: server.revision, value: value() },
      };
    if (!same) {
      server.text = body.value.text;
      server.revision += 1;
    }
    return {
      ok: true,
      status: 200,
      body: { success: true, revision: server.revision, value: value() },
    };
  };
  const open = async () => {
    const tab: any = {};
    tab.c = createContinuityController({
      actorId: ACTOR,
      workspace: { workspace: 'social' },
      storage: storageFor(tab),
      request,
    } as any);
    tabs.push(tab);
    await tab.c.read(CHAT);
    return tab;
  };
  const close = (tab: any) => void tabs.splice(tabs.indexOf(tab), 1);
  const deliver = () => {
    while (queue.length) queue.shift()!();
  };
  const stored = () => (data.has(KEY) ? JSON.parse(data.get(KEY)!) : null);
  const edit = (tab: any, text: string) => tab.c.edit(CHAT, 'draft', { text, replyToId: null });
  const type = (tab: any, text: string) => {
    for (let i = 1; i <= text.length; i++) edit(tab, text.slice(0, i));
  };
  // The send as the dock makes it (sentDraft.mjs): the server clears the draft
  // at the revision the message was written from and answers with the new one.
  const send = async (tab: any, during: () => unknown = () => {}) => {
    const ticket = beginSentDraft(tab.c, CHAT, tab.c.state(CHAT).draft);
    expect(ticket, 'the send carries the draft').not.toBeNull();
    await during();
    server.text = '';
    server.revision += 1;
    return settleSentDraft(tab.c, ticket, { sent: true, clearedRevision: server.revision } as any);
  };
  const draft = (tab: any) => tab.c.state(CHAT).draft;
  return { data, open, close, deliver, stored, send, type, edit, draft, server };
}

describe("another tab's typing is shown, never adopted", () => {
  it('a tab that only watches follows the typing letter by letter', async () => {
    const w = world();
    const typing = await w.open();
    const watching = await w.open();
    w.type(typing, MESSAGE);
    expect(w.draft(watching).text, 'the whole message, not its first letter').toBe(MESSAGE);
    expect(w.draft(watching).dirty, "never this page's own unsaved typing").toBe(false);
    expect(w.draft(watching).conflict, 'another tab typing is not a clash').toBeFalsy();
  });

  it('after the send nothing is left in either tab, in the browser, or on reopening', async () => {
    const w = world();
    const typing = await w.open();
    const watching = await w.open();
    w.type(typing, MESSAGE);
    await w.send(typing);
    await watching.c.read(CHAT);
    expect(w.draft(typing).text).toBe('');
    expect(w.draft(watching)).toMatchObject({ text: '', dirty: false });
    expect(w.stored(), 'nothing unsent is written to the browser').toBeNull();
    w.close(typing);
    w.close(watching);
    const reopened = await w.open();
    expect(w.draft(reopened), 'the stray letter does not come back').toMatchObject({
      text: '',
      dirty: false,
    });
  });

  it('the same holds when the browser delivers the storage events late', async () => {
    const w = world({ lateEvents: true });
    const typing = await w.open();
    const watching = await w.open();
    w.edit(typing, 'y');
    w.deliver();
    await watching.c.read(CHAT); // a refresh lands between two keystrokes
    w.deliver();
    w.type(typing, MESSAGE);
    w.deliver();
    expect(w.draft(typing).conflict, 'the typing tab is never told it clashed').toBeFalsy();
    await w.send(typing);
    w.deliver();
    await watching.c.read(CHAT);
    w.deliver();
    expect(w.draft(watching).text).toBe('');
    expect(w.stored()).toBeNull();
  });

  it("a watching tab never stores an older copy over the typing tab's newer text", async () => {
    const w = world();
    const typing = await w.open();
    const watching = await w.open();
    w.type(typing, 'you');
    await watching.c.read(CHAT); // its refresh writes its record to the browser
    expect(w.stored().draft).toMatchObject({ text: 'you', dirty: true });
    // Its own scrolling is stored beside the other tab's draft, not over it.
    watching.c.edit(CHAT, 'position', { messageId: ROW, offset: 4 });
    expect(w.stored().draft).toMatchObject({ text: 'you', dirty: true });
    expect(w.stored().position.messageId).toBe(ROW);
    w.type(typing, MESSAGE);
    expect(w.draft(typing).text).toBe(MESSAGE);
    expect(w.draft(typing).conflict).toBeFalsy();
  });

  it('a tab opened in the middle of the typing follows it and is cleared with it', async () => {
    const w = world();
    const typing = await w.open();
    w.edit(typing, 'y');
    const opened = await w.open();
    expect(w.draft(opened).text).toBe('y');
    w.type(typing, MESSAGE);
    expect(w.draft(opened)).toMatchObject({ text: MESSAGE, dirty: false });
    await w.send(typing);
    expect(w.draft(opened)).toMatchObject({ text: '', dirty: false });
    await opened.c.read(CHAT);
    expect(w.stored(), 'the first letter is not written back').toBeNull();
  });

  it('an unsent draft left by a closed tab is still restored, kept and saved', async () => {
    const w = world();
    const gone = await w.open();
    w.edit(gone, 'half a thought');
    w.close(gone);
    const reopened = await w.open();
    expect(w.draft(reopened)).toMatchObject({ text: 'half a thought', dirty: true });
    expect(await reopened.c.write(CHAT, 'draft')).toBe(true);
    expect(w.server.text).toBe('half a thought');
  });

  it("an account read on the same revision keeps the other tab's unsaved typing in view", async () => {
    const w = world();
    const typing = await w.open();
    const watching = await w.open();
    w.type(typing, 'you can');
    await watching.c.read(CHAT);
    expect(w.draft(watching).text).toBe('you can');
  });

  it('a newer saved draft from the account replaces what was being shown', async () => {
    const w = world();
    const typing = await w.open();
    const watching = await w.open();
    w.type(typing, 'you can');
    await typing.c.write(CHAT, 'draft');
    w.server.text = 'from the phone';
    w.server.revision += 1;
    await watching.c.read(CHAT);
    expect(w.draft(watching).text).toBe('from the phone');
  });

  it('typing in the watching tab makes the text its own and it saves', async () => {
    const w = world();
    const typing = await w.open();
    const watching = await w.open();
    w.type(typing, 'you');
    w.edit(watching, 'you there');
    expect(w.draft(watching).dirty).toBe(true);
    expect(await watching.c.write(CHAT, 'draft')).toBe(true);
    expect(w.server.text).toBe('you there');
  });

  it('two tabs that both type are still told they clash, and typing on settles it', async () => {
    const w = world();
    const one = await w.open();
    const two = await w.open();
    w.edit(two, 'mine');
    w.edit(one, 'theirs');
    expect(w.draft(two), "a page's own typing is never replaced").toMatchObject({
      text: 'mine',
      conflict: true,
    });
    w.server.text = 'saved elsewhere';
    w.server.revision += 1;
    await two.c.read(CHAT);
    w.edit(two, 'mine again');
    expect(w.draft(two).conflict, 'the person kept typing here: this text wins').toBeFalsy();
    expect(await two.c.write(CHAT, 'draft')).toBe(true);
    expect(w.server.text).toBe('mine again');
  });
});

describe('a sent message does not come back as a draft', () => {
  const written = async () => {
    const w = world();
    const mine = await w.open();
    const other = await w.open();
    w.type(mine, MESSAGE);
    await mine.c.write(CHAT, 'draft');
    await other.c.read(CHAT);
    return { w, mine, other };
  };

  it('when another tab only scrolls while the send is on its way', async () => {
    const { w, mine, other } = await written();
    const next = await w.send(mine, () =>
      other.c.edit(CHAT, 'position', { messageId: ROW, offset: 4 })
    );
    expect(w.draft(mine)).toMatchObject({ text: '', dirty: false });
    expect(next, 'no save puts the sent text back on the account').toBe('done');
  });

  it('when this page re-reads the conversation while the send is on its way', async () => {
    const { w, mine } = await written();
    const next = await w.send(mine, () => mine.c.read(CHAT));
    expect(w.draft(mine)).toMatchObject({ text: '', dirty: false });
    expect(next).toBe('done');
  });

  it('a letter another tab types while the send travels stays with that tab', async () => {
    const { w, mine, other } = await written();
    const next = await w.send(mine, () => w.edit(other, 'y'));
    expect(w.draft(mine)).toMatchObject({ text: 'y', dirty: false });
    expect(next, "this page must not save the other tab's letter").toBe('done');
    expect(w.stored().draft).toMatchObject({ text: 'y', dirty: true });
    w.edit(other, '');
    await other.c.write(CHAT, 'draft');
    expect(w.draft(mine).text, 'cleared there, cleared here').toBe('');
  });

  it('text typed here while the send travels is still kept and saved', async () => {
    const { w, mine } = await written();
    const next = await w.send(mine, () => w.edit(mine, 'And Another Thing'));
    expect(w.draft(mine)).toMatchObject({ text: 'And Another Thing', dirty: true });
    expect(next).toBe('save');
  });
});

describe('the dock around the controller', () => {
  it('a reading position that differs on another device is not a sync problem', async () => {
    let controller: any = null;
    const owner: any = createDockContinuityOwner({ getIdentity: () => ACTOR, notify: () => {} });
    controller = owner.get(
      ACTOR,
      { workspace: 'social' },
      {
        storage: { length: 0, key: () => null, getItem: () => null, setItem() {}, removeItem() {} },
        request: async (body: any) => ({
          ok: false,
          status: 409,
          body: {
            success: false,
            revision: 3,
            value: { messageId: ROW, offset: body.value.offset + 1 },
          },
        }),
      }
    );
    controller.edit(CHAT, 'position', { messageId: ROW, offset: 1 });
    await controller.write(CHAT, 'position');
    expect(controller.state(CHAT).position.conflict).toBe(true);
    expect(owner.needsAttention(controller, CHAT), 'Retry could never settle it').toBe(false);
    // The next scroll chooses this device's position, on the newest revision.
    controller.edit(CHAT, 'position', { messageId: ROW, offset: 9 });
    expect(controller.state(CHAT).position).toMatchObject({ conflict: false, revision: 3 });
    expect(controller.errors.size).toBe(0);
  });

  it('the chat hands other tab writes to the controller and leaves safely', () => {
    const chat = source('MessengerChat.jsx');
    expect(chat).toContain(
      'if (event.key === `${CONTINUITY_PREFIX}${actorId}:${id}`) continuity.acceptLocal(id);'
    );
    expect(chat).toContain("window.addEventListener('storage', stored);");
    // A save made on leaving is not cut off by the tab closing.
    expect(chat).toContain("...(body?.action === 'write' ? { keepalive: true } : {}),");
    // One row per invoice issuer in the inbox: reading it reads all of it.
    expect(chat).toMatch(/request\('mark-read', \{[^}]*includeIssuerThreads: true,\s*\}\)/);
  });
});

describe('World Hub and Club Arena keep one contract', () => {
  const RECORD = {
    actorId: ACTOR,
    conversationId: CHAT,
    draft: { text: 'you', replyToId: null, revision: 9, dirty: true },
    position: { messageId: ROW, offset: 4, revision: 0, dirty: true },
  };

  it('the stored record is the one every build of either site reads and writes', async () => {
    expect(CONTINUITY_PREFIX).toBe('sp-messenger-continuity-v1:');
    const w = world();
    const tab = await w.open();
    w.edit(tab, 'you');
    tab.c.edit(CHAT, 'position', { messageId: ROW, offset: 4 });
    // Exactly these fields: `mirrored` and `peerDirty` are this page's own
    // knowledge and must never reach the browser.
    expect(w.stored()).toEqual(RECORD);
    // Also when the record is written by a tab that only watches.
    const watching = await w.open();
    w.edit(tab, 'you can');
    watching.c.edit(CHAT, 'position', { messageId: ROW, offset: 5 });
    expect(w.stored()).toEqual({
      ...RECORD,
      draft: { ...RECORD.draft, text: 'you can' },
      position: { ...RECORD.position, offset: 5 },
    });
    // And a record left by an older build is read back whole.
    const old = { getItem: (key: string) => (key === KEY ? JSON.stringify(RECORD) : null) };
    const read: any = readLocalContinuity(old, ACTOR, CHAT);
    expect(read.draft).toEqual(RECORD.draft);
    expect(read.position).toEqual(RECORD.position);
  });

  it('the controller is the same code in both repositories', () => {
    const HOW = [
      'messengerContinuity.mjs changed. World Hub runs the same code on the same stored record.',
      'Make the same change in World Hub (src/lib/messengerContinuity.mjs and',
      'src/components/messenger/dock/messengerContinuity.mjs, marker',
      'MSGR-TAB-MIRROR-IS-NOT-A-DRAFT-1, law',
      '__tests__/messenger-tab-mirror-is-not-a-draft.law.test.mjs), raise',
      'CONTINUITY_CONTRACT_VERSION in both, and pin the new version and digest in both laws.',
    ].join(' ');
    const text = source('messengerContinuity.mjs');
    // Comments and spacing may differ between the repositories; code may not.
    const code = text
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '')
      .replace(/\s+/g, '');
    expect((continuityModule as any).CONTINUITY_CONTRACT_VERSION, HOW).toBe(2);
    expect(createHash('sha256').update(code).digest('hex'), HOW).toBe(
      'a30c251c4ac0ec7ce4b78916ba64c16cc231f659b0017c84a2195c653712b1af'
    );
    expect(text).toContain('MSGR-TAB-MIRROR-IS-NOT-A-DRAFT-1');
    expect(text).toContain('MSGR-CONTINUITY-ONE-CONTRACT-1');
  });
});
