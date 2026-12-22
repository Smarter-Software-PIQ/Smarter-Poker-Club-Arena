// LAW (2026-12-22): a photo or video in the floating dock can be sent and is
// private: filed under its conversation, stored by its private address, and
// drawn only from a short-lived source asked for with the reader's session.
//
// What a person saw: every photo and video sent from Club Arena's messenger
// failed with "Upload Could Not Be Started", and photos sent from World Hub
// did not show here. World Hub moved attachments into the private
// messenger_media bucket (its commit 416a13975, #3958, 2026-12-12 UTC) and
// stopped accepting other upload folders; this dock kept asking for 'messages'.
//
// WORLD HUB COUNTERPART, change both together:
//   pages/api/social/upload-url.js, pages/api/messenger/attachment-url.js,
//   src/lib/messenger/privateMessengerMedia.mjs
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import MessengerChat from '../src/components/messenger/dock/MessengerChat';
import * as pacing from '../src/components/messenger/dock/dockRequestPacing.mjs';

const ACTOR = '00000000-0000-4000-8000-000000000001';
const HOST = 'https://project.supabase.co';
const PUT_URL = `${HOST}/storage/v1/object/upload/sign/messenger_media/x?token=put`;
const upper = (n: number) => String(n).padStart(12, '0');
// A conversation of its own per test: sources are remembered for five minutes.
let serial = 0;
let conversation = '';
const objectPath = (n: number) => `${conversation}/1765500000000-p${n}.jpg`;
const privateAddress = (n: number) =>
  `${HOST}/storage/v1/object/authenticated/messenger_media/${objectPath(n)}`;
const earlierAddress = (n: number) =>
  `${HOST}/storage/v1/object/public/social-media/messages/${ACTOR}/${conversation}-${n}.jpg`;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

type Options = {
  messages?: string[];
  upload?: () => Response;
  earlier?: (n: number) => Response;
  sign?: (path: string, n: number) => { data: unknown; error: unknown };
};

function world(options: Options = {}) {
  const calls: { path: string; body: any }[] = [];
  const signed: { bucket: string; path: string; ttl: number }[] = [];
  const channel = { on: () => channel, subscribe: () => channel, send: () => undefined };
  let earlier = 0;
  const services = {
    supabase: {
      channel: () => channel,
      removeChannel: () => undefined,
      storage: {
        from: (bucket: string) => ({
          createSignedUrl: async (path: string, ttl: number) => {
            signed.push({ bucket, path, ttl });
            return options.sign
              ? options.sign(path, signed.length)
              : {
                  data: {
                    signedUrl: `${HOST}/storage/v1/object/sign/${bucket}/${path}?token=t${signed.length}`,
                  },
                  error: null,
                };
          },
        }),
      },
    },
    request: async (path: string, init: { body?: string }) => {
      const body = init.body ? JSON.parse(init.body) : null;
      calls.push({ path, body });
      if (path === '/api/social/upload-url') return (options.upload ?? granted)();
      if (path === '/api/messenger/attachment-url') {
        earlier += 1;
        return options.earlier
          ? options.earlier(earlier)
          : json({
              success: true,
              signedUrl: `${HOST}/signed/earlier?token=${earlier}`,
              expiresIn: 300,
            });
      }
      if (path === '/api/messenger/get-messages')
        return json({
          success: true,
          messages: (options.messages ?? []).map((content, n) => ({
            id: `00000000-0000-4000-8000-${upper(n + 100)}`,
            conversation_id: conversation,
            sender_id: '00000000-0000-4000-8000-000000000009',
            content,
            created_at: `2026-12-20T00:${String(n).padStart(2, '0')}:00.000Z`,
            is_deleted: false,
          })),
        });
      return json({ success: true });
    },
    broadcastSync: () => undefined,
    listenBroadcast: () => () => undefined,
    getPreferences: async () => ({ notifications: true, readReceipts: true }),
    openMessenger: () => undefined,
  };
  return { calls, signed, services };
}
const granted = () =>
  json({ success: true, signedUrl: PUT_URL, publicUrl: null, storedUrl: privateAddress(1) });

const continuity = {
  state: () => ({
    draft: { text: '', replyToId: null, conflict: false },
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
const owner = {
  get: () => continuity,
  subscribe: () => () => undefined,
  flush: () => undefined,
  needsAttention: () => false,
  beginSend: () => ({}),
  endSend: () => undefined,
};
function open(services: unknown) {
  return render(
    <MessengerChat
      {...({
        actorId: ACTOR,
        identity: { current: ACTOR },
        conversation: { id: conversation, title: 'A Friend' },
        services,
        continuityOwner: owner,
        onMinimize: () => undefined,
        onClose: () => undefined,
        onRead: () => undefined,
      } as any)}
    />
  );
}

// The upload itself: a PUT that a test finishes, or that waits to be cancelled.
let puts: { url: string; sent: unknown; aborted: boolean }[] = [];
let putStatus = 200;
class FakeXhr {
  upload: Record<string, unknown> = {};
  status = 0;
  onload?: () => void;
  onabort?: () => void;
  record = { url: '', sent: null as unknown, aborted: false };
  open(_method: string, url: string) {
    this.record.url = url;
    puts.push(this.record);
  }
  setRequestHeader() {}
  send(file: unknown) {
    this.record.sent = file;
    if (!putStatus) return;
    this.status = putStatus;
    queueMicrotask(() => this.onload?.());
  }
  abort() {
    this.record.aborted = true;
    this.onabort?.();
  }
}

// What is near the visible part of the chat, decided by the test.
let watching: { node: Element; show: () => void }[] = [];
class FakeObserver {
  constructor(private answer: (entries: { isIntersecting: boolean }[]) => void) {}
  observe(node: Element) {
    watching.push({ node, show: () => this.answer([{ isIntersecting: true }]) });
  }
  disconnect() {}
}
const showAll = () => act(async () => watching.splice(0).forEach((each) => each.show()));

async function sendPhoto(container: HTMLElement) {
  const photo = new File(['photo'], 'table.jpg', { type: 'image/jpeg' });
  fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [photo] } });
  fireEvent.click(await screen.findByRole('button', { name: 'Send Attachment' }));
  return photo;
}
const sentMessages = (calls: { path: string; body: any }[]) =>
  calls.filter((call) => call.path.includes('send-message')).map((call) => call.body);

beforeEach(() => {
  serial += 1;
  conversation = `00000000-0000-4000-9000-${upper(serial)}`;
  puts = [];
  putStatus = 200;
  watching = [];
  localStorage.clear();
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
  vi.stubGlobal('IntersectionObserver', undefined);
  URL.createObjectURL = () => 'blob:https://smarter.poker/preview';
  URL.revokeObjectURL = () => undefined;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('sending a photo from the dock', () => {
  it('asks for exactly the private upload World Hub accepts and stores the private address', async () => {
    const { calls, services } = world();
    const { container } = open(services);
    const photo = await sendPhoto(container);
    await waitFor(() => expect(sentMessages(calls)).toHaveLength(1));

    // The accepted request shape. A change here must match World Hub's
    // pages/api/social/upload-url.js: 'messages' is not in its UPLOAD_FOLDERS.
    expect(calls.find((call) => call.path === '/api/social/upload-url')!.body).toEqual({
      fileName: 'table.jpg',
      fileSize: photo.size,
      mimeType: 'image/jpeg',
      bucket: 'messenger_media',
      conversationId: conversation,
    });
    expect(puts.map((put) => put.url)).toEqual([PUT_URL]);
    expect(sentMessages(calls)[0].content).toBe(`[Image](${privateAddress(1)})`);
    expect(JSON.stringify(sentMessages(calls))).not.toMatch(/token=|object\/(public|sign)\//);
  });

  it('sends nothing when the answer is not a private address in this conversation', async () => {
    const other = '00000000-0000-4000-9000-999999999999';
    for (const storedUrl of [
      undefined,
      `${HOST}/storage/v1/object/public/social-media/photos/${ACTOR}/a.jpg`,
      `${HOST}/storage/v1/object/public/messenger_media/${objectPath(1)}`,
      `${HOST}/storage/v1/object/sign/messenger_media/${objectPath(1)}?token=t`,
      `${HOST}/storage/v1/object/authenticated/messenger_media/${other}/a.jpg`,
    ]) {
      const { calls, services } = world({
        upload: () => json({ success: true, signedUrl: PUT_URL, publicUrl: storedUrl, storedUrl }),
      });
      const { container } = open(services);
      await sendPhoto(container);
      expect(await screen.findByText('Upload Could Not Be Started')).toBeTruthy();
      expect(puts).toEqual([]);
      expect(sentMessages(calls)).toEqual([]);
      cleanup();
    }
  });

  it('keeps the photo ready, and says why, when World Hub refuses or the upload fails', async () => {
    for (const [status, body, said] of [
      [
        403,
        { error: 'Not A Participant In This Conversation' },
        'Not A Participant In This Conversation',
      ],
      [
        429,
        { error: 'Too many requests', retryAfter: 12 },
        'Too Many Uploads Right Now. Try Again In 12 Seconds',
      ],
      [500, { error: 'Failed to create upload token: x' }, 'Upload Could Not Be Started'],
    ] as const) {
      const { calls, services } = world({ upload: () => json(body, status) });
      const { container } = open(services);
      await sendPhoto(container);
      expect(await screen.findByText(said)).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Send Attachment' })).toBeTruthy();
      expect(sentMessages(calls)).toEqual([]);
      cleanup();
    }
    putStatus = 500;
    const { calls, services } = world();
    const { container } = open(services);
    await sendPhoto(container);
    expect(await screen.findByText('Upload Did Not Complete')).toBeTruthy();
    expect(sentMessages(calls)).toEqual([]);
  });

  it('a chat closed during the upload stops it and sends nothing', async () => {
    putStatus = 0;
    const { calls, services } = world();
    const { container, unmount } = open(services);
    await sendPhoto(container);
    await waitFor(() => expect(puts).toHaveLength(1));
    unmount();
    await act(async () => undefined);
    expect(puts[0].aborted).toBe(true);
    expect(sentMessages(calls)).toEqual([]);
  });
});

describe('showing a photo in the dock', () => {
  const image = () => screen.findByRole('img', { name: 'Photo Attachment' });

  it('draws a private photo from a five-minute source, never from its stored address', async () => {
    const { signed, services } = world({ messages: [`[Image](${privateAddress(1)}) Nice Hand`] });
    const { container } = open(services);
    expect((await image()).getAttribute('src')).toContain('/object/sign/messenger_media/');
    expect(signed).toEqual([{ bucket: 'messenger_media', path: objectPath(1), ttl: 300 }]);
    expect(screen.getByText('Nice Hand')).toBeTruthy();
    expect(container.innerHTML).not.toContain('/object/authenticated/');
    // Held in memory only.
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain('token=');
  });

  it('draws a private video and voice note the same way', async () => {
    const { container } = open(
      world({ messages: [`[Video](${privateAddress(1)})`, `[Audio](${privateAddress(2)})`] })
        .services
    );
    await waitFor(() => {
      for (const tag of ['video', 'audio'])
        expect(container.querySelector(tag)?.getAttribute('src')).toContain('/object/sign/');
    });
  });

  it('still shows a photo sent before the change, through the participants-only route', async () => {
    const { calls, signed, services } = world({ messages: [`[Image](${earlierAddress(1)})`] });
    const { container } = open(services);
    expect((await image()).getAttribute('src')).toBe(`${HOST}/signed/earlier?token=1`);
    expect(calls.find((call) => call.path === '/api/messenger/attachment-url')!.body).toEqual({
      url: earlierAddress(1),
    });
    expect(signed).toEqual([]);
    expect(container.innerHTML).not.toContain('/object/public/');
  });

  it('shows an outside picture as it is and asks for nothing', async () => {
    const gif = 'https://media.giphy.com/media/x/giphy.gif';
    const { calls, signed, services } = world({ messages: [`[GIF](${gif})`] });
    open(services);
    expect((await screen.findByRole('img', { name: 'GIF' })).getAttribute('src')).toBe(gif);
    expect(signed).toEqual([]);
    expect(calls.some((call) => call.path === '/api/messenger/attachment-url')).toBe(false);
  });

  it('a refused reader sees Attachment Unavailable, never the stored address, and can try again', async () => {
    const { signed, services } = world({
      messages: [`[Image](${privateAddress(1)})`],
      sign: (path, n) =>
        n === 1
          ? { data: null, error: { message: 'Object not found' } }
          : { data: { signedUrl: `${HOST}/storage/v1/object/sign/x?token=t` }, error: null },
    });
    const { container } = open(services);
    const again = await screen.findByRole('button', { name: /Attachment Unavailable/ });
    expect(container.innerHTML).not.toContain('messenger_media');
    expect(signed).toHaveLength(1);
    fireEvent.click(again);
    expect(await image()).toBeTruthy();
  });

  it('gets a new source when one that ended is needed, and only then', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { signed, services } = world({ messages: [`[Image](${privateAddress(1)})`] });
    open(services);
    const first = (await image()).getAttribute('src');
    vi.setSystemTime(Date.now() + 6 * 60_000);
    await act(async () => undefined);
    expect(signed).toHaveLength(1);
    fireEvent.error(await image());
    await waitFor(() => expect(signed).toHaveLength(2));
    await waitFor(async () => expect((await image()).getAttribute('src')).not.toBe(first));
    // A fresh source that does not load is a broken file, not an ended link.
    fireEvent.error(await image());
    expect(await screen.findByText(/Tap To Open/)).toBeTruthy();
    expect(signed).toHaveLength(2);
  });

  it('a video whose source ended goes on from the same moment', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { signed, services } = world({ messages: [`[Video](${privateAddress(1)})`] });
    const { container } = open(services);
    const video = () => container.querySelector('video')!;
    await waitFor(() => expect(video()).toBeTruthy());
    video().currentTime = 42;
    vi.setSystemTime(Date.now() + 6 * 60_000);
    fireEvent.error(video());
    await waitFor(() => expect(signed).toHaveLength(2));
    video().currentTime = 0;
    fireEvent.loadedMetadata(video());
    expect(video().currentTime).toBe(42);
  });
});

describe('a chat full of photos stays inside what the servers accept', () => {
  it('asks only for the photos near the visible part, once each', async () => {
    vi.stubGlobal('IntersectionObserver', FakeObserver);
    const messages = Array.from({ length: 50 }, (_, n) => `[Image](${privateAddress(n)})`);
    const { signed, services } = world({ messages: [...messages, messages[0]] });
    open(services);
    await waitFor(() => expect(watching).toHaveLength(51));
    expect(signed).toEqual([]);
    await act(async () => watching.slice(0, 3).forEach((each) => each.show()));
    expect(signed).toHaveLength(3);
    await showAll();
    expect(signed).toHaveLength(50);
  });

  it('never asks World Hub for more than half of its 120 reads a minute, and shows all 150', async () => {
    // World Hub: LIMITS.read in src/lib/apiRateLimit.js, 120 a minute.
    expect(pacing.WORLD_HUB_READS_PER_MINUTE).toBe(120);
    expect(pacing.DOCK_EARLIER_SOURCES_PER_MINUTE).toBeLessThanOrEqual(60);
    expect(pacing.DOCK_ATTACHMENTS_AT_MOST).toBe(150);
    const { createDockAttachmentSources } =
      await import('../src/components/messenger/dock/dockChatPacing.mjs');
    vi.useFakeTimers();
    const sources = createDockAttachmentSources();
    const asked: number[] = [];
    let shown = 0;
    const start = Date.now();
    let refuse = true;
    for (let n = 0; n < 150; n++)
      sources.ask({
        value: earlierAddress(n),
        actorId: ACTOR,
        sign: async () => {
          asked.push(Date.now() - start);
          // One refusal with a wait: nothing is asked inside that wait.
          if (n === 59 && refuse) {
            refuse = false;
            return { retryAfterMs: 90_000 };
          }
          return { src: `${HOST}/signed`, expiresAt: Date.now() + 300_000 };
        },
        onAnswer: (source: unknown) => {
          if (source) shown += 1;
        },
      });
    await vi.advanceTimersByTimeAsync(1000);
    expect(asked).toHaveLength(60);
    await vi.advanceTimersByTimeAsync(88_000);
    expect(asked).toHaveLength(60);
    await vi.advanceTimersByTimeAsync(240_000);
    expect(shown).toBe(150);
    for (const from of asked)
      expect(asked.filter((at) => at >= from && at < from + 60_000).length).toBeLessThanOrEqual(60);
  });

  it('drops a lookup nobody waits for and never shares a source between accounts', async () => {
    const { createDockAttachmentSources } =
      await import('../src/components/messenger/dock/dockChatPacing.mjs');
    vi.useFakeTimers();
    const sources = createDockAttachmentSources();
    const by: string[] = [];
    const ask = (n: number, actorId: string) =>
      sources.ask({
        value: earlierAddress(n),
        actorId,
        sign: async () => {
          by.push(`${actorId}:${n}`);
          return { src: `${HOST}/signed`, expiresAt: Date.now() + 300_000 };
        },
        onAnswer: () => undefined,
      });
    const cancels = Array.from({ length: 61 }, (_, n) => ask(n, 'a'));
    cancels[60]();
    await vi.advanceTimersByTimeAsync(61_000);
    expect(by).toHaveLength(60);
    ask(0, 'a');
    ask(0, 'b');
    await vi.advanceTimersByTimeAsync(0);
    expect(by.slice(60)).toEqual(['b:0']);
  });
});
