#!/usr/bin/env node
/**
 * MOVE THE OLD PUBLIC MESSENGER ATTACHMENTS AND BANKROLL RECEIPTS INTO THEIR
 * PRIVATE BUCKETS (2026-12-11, security lane Y2; follows World Hub #3913).
 *
 * World Hub #3913 made new Messenger attachments private (messenger_media,
 * participant rule) and new bankroll files private (bankroll-private, owner
 * rule) but left the files written before it where they were: 7 Messenger
 * attachments in the PUBLIC social-media bucket under messages/<uid>/ and 6
 * bankroll receipts in the PUBLIC user-media bucket under <uid>/bankroll/.
 * Anyone holding one of those links can still open it. This one-shot door
 * moves exactly those 13 objects (pinned below by object id, read from
 * production on 2026-12-11) and nothing else:
 *
 *   1. copy the bytes to the private bucket, under the owner-scoped path its
 *      storage rule reads: messenger_media/<conversation id>/<file> (the
 *      conversation of the one message that names it) and
 *      bankroll-private/<owner id>/bankroll/<file> (unchanged path);
 *   2. prove the copy: same sha256 as the source, read back through a signed
 *      URL of the private bucket;
 *   3. point the referencing row at the private copy: the message's
 *      `[Image](<public url>)` becomes the AUTHENTICATED storage address that
 *      World Hub signs for a participant (messengerMediaStoredUrl). No bankroll
 *      row names any of the 6 receipts (bankroll_receipts is empty and no
 *      ledger, toke, dealer or tax row holds their name, read 2026-12-11), so
 *      those have no row to update;
 *   4. only then delete the public copy, and prove its public URL is gone.
 *
 * Every step is idempotent: a second run finds each object already moved and
 * changes nothing. `plan` (the default) only reads. `apply` refuses unless
 * World Hub #3913 is MERGED (its readers must understand the new addresses
 * first) and both private buckets exist and are private. It logs object ids
 * and actions only, never a file name, a URL or any content.
 */
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

export const WORLD_HUB_PR = "World Hub main's private-file readers (#3913, reopened as #3958)";

// Read from storage.objects and social_messages on 2026-12-11 (lane Y2).
export const PINNED = [
  // Messenger attachments: social-media/messages/<sender>/<file> -> messenger_media/<conversation>/<file>
  {
    id: '22817d50-a8d0-4384-93f9-b472c1072fcc',
    kind: 'message',
    from: [
      'social-media',
      'messages/3c13fd58-f130-4ebe-9c70-880da3541835/1796443248573_62frez_22685.jpg',
    ],
    conversation: '3abd9620-149e-4bf3-9c01-5daa47cc48be',
    message: '2ba7d435-0b9c-4870-b07a-ca00e4705e91',
  },
  {
    id: '8a4d38e0-edd6-460b-bf23-f3c8e489e3be',
    kind: 'message',
    from: [
      'social-media',
      'messages/47965354-0e56-43ef-931c-ddaab82af765/1794200460669_nop2fk_Screenshot_2026-11-08_at_11.00.24_PM.png',
    ],
    conversation: 'a2a66bbc-9746-479a-bb55-575dac37c657',
    message: '48dc6c5d-b170-4587-8686-553c200e0d94',
  },
  {
    id: '5cea4fdd-ed0c-4ba0-ac33-19869a8fad1a',
    kind: 'message',
    from: [
      'social-media',
      'messages/47965354-0e56-43ef-931c-ddaab82af765/1795626101585_zxuis2_IMG_2400.jpeg',
    ],
    conversation: 'fa402074-3c38-4a2d-a911-827eeb741c57',
    message: 'f415e097-dd1e-4738-b700-fa8ce43019fd',
  },
  {
    id: 'a2f40481-cc9c-4da5-a1a5-ab4cd812077a',
    kind: 'message',
    from: [
      'social-media',
      'messages/c9b675bc-cd6f-4196-9483-2959ade947b5/1794202206547_76uoz9_82832.jpg',
    ],
    conversation: 'a2a66bbc-9746-479a-bb55-575dac37c657',
    message: 'e5e7cab6-124b-4d5c-94a1-2bcc30eae514',
  },
  {
    id: 'f4ed4131-e7ea-43c2-a317-f34e42e16dd3',
    kind: 'message',
    from: [
      'social-media',
      'messages/ddd3723e-ab59-4fc7-9c7f-1ddba4a429f0/1796168903816_6a7gb5_IMG_2831.png',
    ],
    conversation: '53715d83-aeed-4f58-a6fa-e507f4217b9b',
    message: '1eb15c92-4a72-4726-a64a-e117edaf07c3',
  },
  {
    id: 'a0ea3512-79a7-4401-879f-8c243eb2e648',
    kind: 'message',
    from: [
      'social-media',
      'messages/ddd3723e-ab59-4fc7-9c7f-1ddba4a429f0/1796168925672_7g8vk6_IMG_2832.png',
    ],
    conversation: '53715d83-aeed-4f58-a6fa-e507f4217b9b',
    message: '3805ce0d-5bbc-4b1a-9e17-385b65ca30f7',
  },
  {
    id: '70249339-817b-441b-9d5f-1cf8059685c1',
    kind: 'message',
    from: [
      'social-media',
      'messages/ddd3723e-ab59-4fc7-9c7f-1ddba4a429f0/1796168943597_6zmkxe_IMG_2828.png',
    ],
    conversation: '53715d83-aeed-4f58-a6fa-e507f4217b9b',
    message: '7438ac60-b09d-4e83-b5fe-15262ee217a3',
  },
  // Bankroll receipts: user-media/<owner>/bankroll/<file> -> bankroll-private/<owner>/bankroll/<file>
  {
    id: '6791b1ca-e571-493e-a60b-dd238f9da4e9',
    kind: 'bankroll',
    from: [
      'user-media',
      '47965354-0e56-43ef-931c-ddaab82af765/bankroll/1788883494004_jooyru1bp.jpg',
    ],
  },
  {
    id: 'c66a12cb-6df0-4125-9683-ac528efa7494',
    kind: 'bankroll',
    from: [
      'user-media',
      '47965354-0e56-43ef-931c-ddaab82af765/bankroll/1788884835952_4gvkj6nal.jpg',
    ],
  },
  {
    id: '0950f73d-d7e8-453c-af00-cd541dd0c3de',
    kind: 'bankroll',
    from: [
      'user-media',
      '47965354-0e56-43ef-931c-ddaab82af765/bankroll/1788886291436_0fsmsjcan.jpg',
    ],
  },
  {
    id: '39cddbb6-ad16-4bd7-8a99-69dccc618601',
    kind: 'bankroll',
    from: [
      'user-media',
      '47965354-0e56-43ef-931c-ddaab82af765/bankroll/1788886430959_fllygml87.jpg',
    ],
  },
  {
    id: '224300e3-c678-440d-bbdc-f0798fcc2065',
    kind: 'bankroll',
    from: [
      'user-media',
      '9b027798-9532-403f-a5c1-15554ce2959c/bankroll/1788888667159_qbd9rviro.jpg',
    ],
  },
  {
    id: '3e674fa1-bb0f-49b0-b203-076d1cd86caa',
    kind: 'bankroll',
    from: [
      'user-media',
      '9b027798-9532-403f-a5c1-15554ce2959c/bankroll/1788973921302_agqz5ges3.jpg',
    ],
  },
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Where an object goes. Messenger: its conversation's folder; bankroll: the same owner path. */
export function destinationOf(item) {
  const [, path] = item.from;
  const file = path.split('/').pop();
  if (!file || file.includes('..')) throw new Error(`bad source path for ${item.id}`);
  if (item.kind === 'message') {
    if (!UUID.test(item.conversation) || !UUID.test(item.message))
      throw new Error(`bad message pin ${item.id}`);
    return ['messenger_media', `${item.conversation}/${file}`];
  }
  if (item.kind === 'bankroll') {
    const [owner, folder] = path.split('/');
    if (!UUID.test(owner) || folder !== 'bankroll') throw new Error(`bad bankroll pin ${item.id}`);
    return ['bankroll-private', path];
  }
  throw new Error(`unknown kind for ${item.id}`);
}

const q = (s) => encodeURIComponent(s).replace(/%2F/g, '/');
export const publicUrl = (base, bucket, path) =>
  `${base}/storage/v1/object/public/${q(bucket)}/${q(path)}`;
export const storedUrl = (base, bucket, path) =>
  `${base}/storage/v1/object/authenticated/${q(bucket)}/${q(path)}`;

/** The message text with every reference to the old public object pointed at the private one. */
export function rewriteMessage(content, base, item) {
  const [fb, fp] = item.from;
  const [tb, tp] = destinationOf(item);
  const oldForms = [publicUrl(base, fb, fp), `${base}/storage/v1/object/public/${fb}/${fp}`];
  let next = content;
  for (const form of oldForms) next = next.split(form).join(storedUrl(base, tb, tp));
  return next;
}

const sha = (buf) => createHash('sha256').update(buf).digest('hex');

export function storageClient({ url, key, fetchImpl = fetch }) {
  const base = url.replace(/\/+$/, '');
  const h = { Authorization: `Bearer ${key}`, apikey: key };
  const call = async (method, path, { body, headers } = {}) =>
    fetchImpl(`${base}${path}`, { method, headers: { ...h, ...(headers || {}) }, body });
  return {
    base,
    async bucket(id) {
      const r = await call('GET', `/storage/v1/bucket/${q(id)}`);
      if (r.status === 400 || r.status === 404) return null;
      if (!r.ok) throw new Error(`bucket ${id}: http ${r.status}`);
      return r.json();
    },
    async get(bucket, path) {
      const r = await call('GET', `/storage/v1/object/authenticated/${q(bucket)}/${q(path)}`);
      if (r.status === 400 || r.status === 404) return null;
      if (!r.ok) throw new Error(`read: http ${r.status}`);
      return {
        bytes: Buffer.from(await r.arrayBuffer()),
        type: r.headers.get('content-type') || 'application/octet-stream',
      };
    },
    async put(bucket, path, bytes, type) {
      const r = await call('POST', `/storage/v1/object/${q(bucket)}/${q(path)}`, {
        body: bytes,
        headers: { 'Content-Type': type, 'x-upsert': 'false', 'Cache-Control': 'max-age=3600' },
      });
      if (!r.ok) throw new Error(`write: http ${r.status}`);
    },
    async signedRead(bucket, path) {
      const r = await call('POST', `/storage/v1/object/sign/${q(bucket)}/${q(path)}`, {
        body: JSON.stringify({ expiresIn: 60 }),
        headers: { 'Content-Type': 'application/json' },
      });
      if (!r.ok) throw new Error(`sign: http ${r.status}`);
      const { signedURL } = await r.json();
      const g = await fetchImpl(`${base}/storage/v1${signedURL}`);
      if (!g.ok) throw new Error(`signed read: http ${g.status}`);
      return Buffer.from(await g.arrayBuffer());
    },
    async publicStatus(bucket, path) {
      const r = await fetchImpl(`${publicUrl(base, bucket, path)}?cb=${Date.now()}`, {
        method: 'GET',
      });
      return r.status;
    },
    async remove(bucket, path) {
      const r = await call('DELETE', `/storage/v1/object/${q(bucket)}`, {
        body: JSON.stringify({ prefixes: [path] }),
        headers: { 'Content-Type': 'application/json' },
      });
      if (!r.ok) throw new Error(`delete: http ${r.status}`);
    },
    async message(id) {
      const r = await call(
        'GET',
        `/rest/v1/social_messages?id=eq.${id}&select=id,conversation_id,content`
      );
      if (!r.ok) throw new Error(`message read: http ${r.status}`);
      const rows = await r.json();
      return rows[0] || null;
    },
    async setMessage(id, before, after) {
      // Only if the row still holds exactly what we read: a concurrent edit wins.
      const r = await call(
        'PATCH',
        `/rest/v1/social_messages?id=eq.${id}&content=eq.${encodeURIComponent(before)}`,
        {
          body: JSON.stringify({ content: after }),
          headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
        }
      );
      if (!r.ok) throw new Error(`message update: http ${r.status}`);
      const rows = await r.json();
      if (rows.length !== 1) throw new Error('message changed underneath; nothing written');
    },
  };
}

// The readers that understand the private addresses. World Hub #3913 was
// reopened as #3958 (a draft could not be marked ready), so a pull-request
// number is the wrong proof: what matters is that these files are on World Hub
// main. Exported so the test pins the list (2026-12-11).
export const WORLD_HUB_READERS = [
  'pages/api/messenger/attachment-url.js',
  'src/lib/messenger/useMessageAttachmentSrc.js',
  'src/components/bankroll/BankrollFile.jsx',
];

/** true when every reader is on World Hub main, false when one is missing, null when it cannot tell. */
export async function worldHubPrMerged(fetchImpl = fetch) {
  for (const path of WORLD_HUB_READERS) {
    let r;
    try {
      r = await fetchImpl(
        `https://api.github.com/repos/Smarter-Poker/Smarter-Poker-World-Hub/contents/${path}?ref=main`,
        {
          headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': 'club-arena-move-old-public-files',
          },
        }
      );
    } catch {
      return null; // could not tell
    }
    if (r.status === 404) return false;
    if (!r.ok) return null; // could not tell
  }
  return true;
}

/** One object, start to finish; idempotent. Returns the actions taken (or planned). */
export async function moveOne(s, item, { apply }) {
  const [fb, fp] = item.from;
  const [tb, tp] = destinationOf(item);
  const actions = [];
  const src = await s.get(fb, fp);
  let dst = await s.get(tb, tp);
  if (!src && !dst)
    throw new Error(`object ${item.id}: neither the public copy nor the private copy exists`);
  if (src && dst && sha(src.bytes) !== sha(dst.bytes))
    throw new Error(
      `object ${item.id}: a different file already sits at the private path; refusing`
    );

  if (!dst) {
    actions.push('copy');
    if (apply) {
      await s.put(tb, tp, src.bytes, src.type);
      dst = await s.get(tb, tp);
      if (!dst || sha(dst.bytes) !== sha(src.bytes))
        throw new Error(`object ${item.id}: copy did not read back identical`);
    }
  }
  const want = src ? sha(src.bytes) : sha(dst.bytes);
  if (apply || dst) {
    const viaSigned = await s.signedRead(tb, tp);
    if (sha(viaSigned) !== want) throw new Error(`object ${item.id}: signed read differs`);
    actions.push('signed-read-verified');
  }

  if (item.kind === 'message') {
    const row = await s.message(item.message);
    if (!row || row.conversation_id !== item.conversation)
      throw new Error(`object ${item.id}: its message is gone or moved`);
    const next = rewriteMessage(row.content, s.base, item);
    if (next !== row.content) {
      actions.push('point-message');
      if (apply) await s.setMessage(item.message, row.content, next);
    } else if (!row.content.includes(storedUrl(s.base, tb, tp))) {
      throw new Error(`object ${item.id}: the message names neither the old nor the new address`);
    }
  }

  if (src) {
    actions.push('delete-public-copy');
    if (apply) {
      await s.remove(fb, fp);
      const status = await s.publicStatus(fb, fp);
      if (status === 200)
        throw new Error(`object ${item.id}: public URL still answers after delete`);
      actions.push('public-url-gone');
    }
  }
  if (actions.length === 1 && actions[0] === 'signed-read-verified') actions.push('already-moved');
  return actions;
}

export async function run({ apply, s, prMerged, log = console.log }) {
  if (apply) {
    if (prMerged !== true)
      throw new Error(
        `refusing to apply: ${WORLD_HUB_PR} is ${prMerged === false ? 'not merged' : 'unreadable'}; its readers must understand the private addresses first`
      );
    for (const b of ['messenger_media', 'bankroll-private']) {
      const meta = await s.bucket(b);
      if (!meta)
        throw new Error(
          `refusing to apply: bucket ${b} does not exist yet (install its migration first)`
        );
      if (meta.public !== false) throw new Error(`refusing to apply: bucket ${b} is not private`);
    }
  }
  const results = [];
  for (const item of PINNED) {
    try {
      const actions = await moveOne(s, item, { apply });
      log(`${item.id} ${item.kind} ${apply ? 'did' : 'would'}: ${actions.join(', ')}`);
      results.push({ id: item.id, ok: true, actions });
    } catch (e) {
      log(`${item.id} ${item.kind} FAILED: ${e.message}`);
      results.push({ id: item.id, ok: false, error: e.message });
    }
  }
  return results;
}

async function main() {
  const mode = process.argv[2] || 'plan';
  if (!['plan', 'apply'].includes(mode)) {
    console.error('usage: move-old-public-files-private.mjs [plan|apply]');
    return 2;
  }
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error(
      'refusing: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must come from the environment'
    );
    return 2;
  }
  const prMerged = await worldHubPrMerged();
  console.log(`World Hub readers on main: ${prMerged === null ? 'unknown' : prMerged}`);
  let results;
  try {
    results = await run({ apply: mode === 'apply', s: storageClient({ url, key }), prMerged });
  } catch (e) {
    console.error(e.message);
    return 1;
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log(
    `${results.length - failed} of ${results.length} object(s) ${mode === 'apply' ? 'moved or already moved' : 'planned'}; ${failed} failed`
  );
  return failed ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exit(await main());
