/**
 * 2026-12-30: a message Messenger refused lost its Retry, which was right, but
 * nothing replaced it. The words stayed in the chat and could never be sent
 * again in that conversation, even once the player could be messaged.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import MessengerChat from '../../src/components/messenger/dock/MessengerChat';
import {
  createMessengerSendOperation,
  restoreMessengerSendOperations,
  saveMessengerSendOperation,
} from '../../src/components/messenger/dock/messengerSendOperation.mjs';

const ACTOR = '00000000-0000-4000-8000-000000000001';
const CHAT = '00000000-0000-4000-9000-000000000002';
const TEXT = 'See You At The Table';
const REFUSED = 'You cannot send to this conversation.';
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

let sent: string[] = [];
function open() {
  const channel = { on: () => channel, subscribe: () => channel, send: () => undefined };
  const continuity = {
    state: () => ({
      draft: { text: TEXT, replyToId: null, conflict: false },
      position: { messageId: null, offset: 0 },
    }),
    errors: new Map(),
    edit: () => undefined,
    write: async () => undefined,
    read: async () => undefined,
    resolve: () => undefined,
    acceptLocal: () => undefined,
    acceptCommit: () => undefined,
    clearDraftIfUnchanged: () => undefined,
  };
  const props = {
    actorId: ACTOR,
    identity: { current: ACTOR },
    conversation: { id: CHAT, title: 'A Friend' },
    services: {
      supabase: { channel: () => channel, removeChannel: () => undefined },
      request: async (path: string, init: { body: string }) => {
        if (path === '/api/messenger/get-messages') return json({ success: true, messages: [] });
        if (path !== '/api/messenger/send-message') return json({ success: true });
        sent.push(JSON.parse(init.body).requestId);
        return json({ success: false, error: 'Blocked' }, 403);
      },
      broadcastSync: () => undefined,
      listenBroadcast: () => () => undefined,
      getPreferences: async () => ({ notifications: true, readReceipts: true }),
      openMessenger: () => undefined,
    },
    continuityOwner: {
      get: () => continuity,
      subscribe: () => () => undefined,
      flush: () => undefined,
      needsAttention: () => false,
      beginSend: () => ({}),
      endSend: () => undefined,
    },
    onMinimize: () => undefined,
    onClose: () => undefined,
    onRead: () => undefined,
  };
  return render(<MessengerChat {...(props as any)} />);
}
const stored = () => restoreMessengerSendOperations(localStorage, ACTOR);
const pressSend = () => fireEvent.click(screen.getByRole('button', { name: 'Send Message' }));

beforeEach(() => {
  sent = [];
  localStorage.clear();
  vi.stubGlobal('IntersectionObserver', undefined);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('a refused message in the floating chat', () => {
  it('can be removed after a reload, and then the same words can be sent again', async () => {
    const refused = createMessengerSendOperation({
      actorId: ACTOR,
      conversationId: CHAT,
      content: TEXT,
    });
    saveMessengerSendOperation(localStorage, { ...refused, refusal: 403 });
    open();
    expect((await screen.findByText(REFUSED)).getAttribute('role')).toBe('alert');
    expect(screen.queryByRole('button', { name: 'Not Sent. Retry' })).toBeNull();
    pressSend();
    expect(sent, 'the refused request is never repeated').toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(stored()).toEqual([]);
    expect(screen.queryByText(REFUSED)).toBeNull();
    expect(sent, 'removing sends nothing').toEqual([]);

    pressSend();
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0], 'a new decision is a new request').not.toBe(refused.requestId);
  });

  it('offers no Remove for a message whose outcome is unknown', async () => {
    saveMessengerSendOperation(
      localStorage,
      createMessengerSendOperation({ actorId: ACTOR, conversationId: CHAT, content: TEXT })
    );
    open();
    expect(await screen.findByRole('button', { name: 'Not Sent. Retry' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
    expect(stored()).toHaveLength(1);
  });
});
