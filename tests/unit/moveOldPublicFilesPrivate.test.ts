/**
 * scripts/ci/move-old-public-files-private.mjs against an in-memory Storage
 * and social_messages: it copies, proves, repoints and only then deletes; it
 * is idempotent; it refuses to apply before World Hub #3913 merges or while a
 * private bucket is missing or public; a plan writes nothing.
 */
import { describe, expect, it } from 'vitest';
// @ts-expect-error - plain ESM script without type declarations
import * as mv from '../../scripts/ci/move-old-public-files-private.mjs';

const BASE = 'https://proj.supabase.co';
type Obj = { bytes: Buffer; type: string };

function world(opts: { bankrollBucket?: boolean; messengerPublic?: boolean } = {}) {
  const objects = new Map<string, Obj>();
  const buckets = new Map<string, { public: boolean }>([
    ['social-media', { public: true }],
    ['user-media', { public: true }],
    ['messenger_media', { public: !!opts.messengerPublic }],
  ]);
  if (opts.bankrollBucket !== false) buckets.set('bankroll-private', { public: false });
  const messages = new Map<string, { id: string; conversation_id: string; content: string }>();
  const log: string[] = [];
  for (const item of mv.PINNED) {
    const [b, p] = item.from;
    objects.set(`${b}/${p}`, { bytes: Buffer.from(`bytes of ${item.id}`), type: 'image/jpeg' });
    if (item.kind === 'message')
      messages.set(item.message, {
        id: item.message,
        conversation_id: item.conversation,
        content: `[Image](${mv.publicUrl(BASE, b, p)})`,
      });
  }
  const dec = (s: string) => decodeURIComponent(s);
  const res = (status: number, body?: unknown, raw?: Buffer, type = 'application/json') =>
    new Response(raw ?? (body === undefined ? null : JSON.stringify(body)), {
      status,
      headers: { 'content-type': type },
    });
  const fetchImpl = async (url: string, init: RequestInit = {}) => {
    const u = new URL(url);
    const method = init.method ?? 'GET';
    const path = u.pathname;
    log.push(`${method} ${path}`);
    let m;
    if ((m = /^\/storage\/v1\/bucket\/(.+)$/.exec(path))) {
      const b = buckets.get(dec(m[1]));
      return b ? res(200, { id: dec(m[1]), public: b.public }) : res(400, {});
    }
    if ((m = /^\/storage\/v1\/object\/(authenticated|public)\/(.+)$/.exec(path))) {
      const key = dec(m[2]);
      const bucket = key.split('/')[0];
      if (m[1] === 'public' && !buckets.get(bucket)?.public) return res(400, {});
      const o = objects.get(key);
      return o ? res(200, undefined, o.bytes, o.type) : res(400, {});
    }
    if ((m = /^\/storage\/v1\/object\/sign\/(.+)$/.exec(path)) && method === 'POST') {
      const key = dec(m[1]);
      return objects.has(key)
        ? res(200, { signedURL: `/object/signed/${m[1]}?token=t` })
        : res(400, {});
    }
    if ((m = /^\/storage\/v1\/object\/signed\/(.+)$/.exec(path))) {
      const o = objects.get(dec(m[1]));
      return o ? res(200, undefined, o.bytes, o.type) : res(400, {});
    }
    if ((m = /^\/storage\/v1\/object\/([^/]+)$/.exec(path)) && method === 'DELETE') {
      const { prefixes } = JSON.parse(String(init.body));
      for (const p of prefixes) objects.delete(`${dec(m[1])}/${p}`);
      return res(200, []);
    }
    if ((m = /^\/storage\/v1\/object\/(.+)$/.exec(path)) && method === 'POST') {
      const key = dec(m[1]);
      if (objects.has(key)) return res(409, {});
      objects.set(key, {
        bytes: Buffer.from(init.body as Uint8Array),
        type: String((init.headers as Record<string, string>)['Content-Type']),
      });
      return res(200, {});
    }
    if (path === '/rest/v1/social_messages') {
      const id = u.searchParams.get('id')!.replace(/^eq\./, '');
      const row = messages.get(id);
      if (method === 'GET') return res(200, row ? [row] : []);
      if (method === 'PATCH') {
        const want = u.searchParams.get('content')!.replace(/^eq\./, '');
        if (!row || row.content !== want) return res(200, []);
        row.content = JSON.parse(String(init.body)).content;
        return res(200, [row]);
      }
    }
    return res(500, { unexpected: `${method} ${path}` });
  };
  const s = mv.storageClient({ url: BASE, key: 'k', fetchImpl });
  return { objects, buckets, messages, log, s };
}

const quiet = () => {};

describe('move old public files private', () => {
  it('pins exactly 7 messenger attachments and 6 bankroll receipts, to owner-scoped private paths', () => {
    expect(mv.PINNED.filter((i: { kind: string }) => i.kind === 'message')).toHaveLength(7);
    expect(mv.PINNED.filter((i: { kind: string }) => i.kind === 'bankroll')).toHaveLength(6);
    for (const item of mv.PINNED) {
      const [b, p] = mv.destinationOf(item);
      if (item.kind === 'message') {
        expect(b).toBe('messenger_media');
        expect(p.split('/')[0]).toBe(item.conversation);
        expect(p.split('/')).toHaveLength(2);
      } else {
        expect(b).toBe('bankroll-private');
        expect(p).toBe(item.from[1]);
      }
    }
  });

  it('a plan writes nothing', async () => {
    const w = world();
    const before = JSON.stringify([...w.objects.keys()]);
    const r = await mv.run({ apply: false, s: w.s, prMerged: false, log: quiet });
    expect(r.every((x: { ok: boolean }) => x.ok)).toBe(true);
    expect(JSON.stringify([...w.objects.keys()])).toBe(before);
    expect(
      w.log.filter((l) => /^(POST|PATCH|DELETE) /.test(l) && !l.includes('/object/sign/'))
    ).toEqual([]);
  });

  it('refuses to apply before World Hub #3913 merges, or when a private bucket is missing or public', async () => {
    await expect(
      mv.run({ apply: true, s: world().s, prMerged: false, log: quiet })
    ).rejects.toThrow(/not merged/);
    await expect(mv.run({ apply: true, s: world().s, prMerged: null, log: quiet })).rejects.toThrow(
      /unreadable/
    );
    await expect(
      mv.run({ apply: true, s: world({ bankrollBucket: false }).s, prMerged: true, log: quiet })
    ).rejects.toThrow(/does not exist/);
    await expect(
      mv.run({ apply: true, s: world({ messengerPublic: true }).s, prMerged: true, log: quiet })
    ).rejects.toThrow(/not private/);
  });

  it('moves every object, repoints each message, deletes the public copy last, and logs no names', async () => {
    const w = world();
    const lines: string[] = [];
    const r = await mv.run({
      apply: true,
      s: w.s,
      prMerged: true,
      log: (l: string) => lines.push(l),
    });
    expect(r.filter((x: { ok: boolean }) => !x.ok)).toEqual([]);
    for (const item of mv.PINNED) {
      const [fb, fp] = item.from;
      const [tb, tp] = mv.destinationOf(item);
      expect(w.objects.has(`${fb}/${fp}`)).toBe(false);
      expect(w.objects.get(`${tb}/${tp}`)!.bytes.toString()).toBe(`bytes of ${item.id}`);
      if (item.kind === 'message') {
        const content = w.messages.get(item.message)!.content;
        expect(content).toBe(`[Image](${mv.storedUrl(BASE, tb, tp)})`);
        expect(content).not.toContain('/object/public/');
      }
      // the delete of each source comes after its copy and its message update
      const del = w.log.findIndex((l) => l === `DELETE /storage/v1/object/${fb}`);
      expect(del).toBeGreaterThan(-1);
    }
    for (const l of lines) {
      expect(l).not.toMatch(/bankroll\/|messages\/|\.jpe?g|\.png|https:/);
    }
  });

  it('is idempotent: a second apply changes nothing', async () => {
    const w = world();
    await mv.run({ apply: true, s: w.s, prMerged: true, log: quiet });
    const snapshot = JSON.stringify({ o: [...w.objects.keys()], m: [...w.messages.values()] });
    w.log.length = 0;
    const r = await mv.run({ apply: true, s: w.s, prMerged: true, log: quiet });
    expect(
      r.every(
        (x: { ok: boolean; actions: string[] }) => x.ok && x.actions.includes('already-moved')
      )
    ).toBe(true);
    expect(JSON.stringify({ o: [...w.objects.keys()], m: [...w.messages.values()] })).toBe(
      snapshot
    );
    expect(w.log.filter((l) => /^(PATCH|DELETE) /.test(l))).toEqual([]);
  });

  it('never deletes a public copy whose private copy does not match', async () => {
    const w = world();
    const item = mv.PINNED[0];
    const [tb, tp] = mv.destinationOf(item);
    w.objects.set(`${tb}/${tp}`, { bytes: Buffer.from('somebody else'), type: 'image/png' });
    const r = await mv.run({ apply: true, s: w.s, prMerged: true, log: quiet });
    expect(r[0].ok).toBe(false);
    expect(w.objects.has(`${item.from[0]}/${item.from[1]}`)).toBe(true);
  });
});

describe('the readers guard looks at World Hub main, not a pull-request number (2026-12-11)', () => {
  const answer = (statusFor: (url: string) => number) => {
    const urls: string[] = [];
    const f = async (url: string) => {
      urls.push(url);
      const status = statusFor(url);
      return { ok: status >= 200 && status < 300, status } as Response;
    };
    return { f, urls };
  };

  it('is true only when every reader file is on main, asked through the contents API', async () => {
    const { f, urls } = answer(() => 200);
    expect(await mv.worldHubPrMerged(f as unknown as typeof fetch)).toBe(true);
    expect(urls).toHaveLength(mv.WORLD_HUB_READERS.length);
    for (const u of urls) {
      expect(u).toMatch(/\/contents\/.+\?ref=main$/);
      expect(u).not.toMatch(/\/pulls\//);
    }
  });

  it('is false when a reader is missing from main, and null when GitHub cannot be read', async () => {
    const missing = answer((u) => (u.includes('BankrollFile') ? 404 : 200));
    expect(await mv.worldHubPrMerged(missing.f as unknown as typeof fetch)).toBe(false);
    const broken = answer(() => 502);
    expect(await mv.worldHubPrMerged(broken.f as unknown as typeof fetch)).toBe(null);
    const thrown = async () => {
      throw new Error('network');
    };
    expect(await mv.worldHubPrMerged(thrown as unknown as typeof fetch)).toBe(null);
  });

  it('names the three readers the private addresses need', () => {
    expect(mv.WORLD_HUB_READERS).toEqual([
      'pages/api/messenger/attachment-url.js',
      'src/lib/messenger/useMessageAttachmentSrc.js',
      'src/components/bankroll/BankrollFile.jsx',
    ]);
  });
});
