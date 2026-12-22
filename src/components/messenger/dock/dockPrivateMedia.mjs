// A photo, video or voice note in the floating dock is PRIVATE: how it is sent
// and how its source is asked for. No React here, so a test drives all of it.
//
// WORLD HUB COUNTERPART (Smarter-Poker-World-Hub). This dock has no upload or
// signing API of its own. If any of these changes there, change it here too:
//   pages/api/social/upload-url.js                  accepted upload request, UPLOAD_FOLDERS
//   pages/api/messenger/attachment-url.js           link for an attachment sent before 2026-12-12
//   src/lib/messenger/privateMessengerMedia.mjs     the address formats below
//   src/components/messenger/dock/MessengerChat.jsx World Hub's own dock
//
// A message stores one of three things:
//   1. a messenger_media address (private; answers nobody without a session):
//      signed for five minutes with the reader's own session, so the storage
//      participant policy decides;
//   2. an address in social-media/messages/ (sent before 2026-12-12): a
//      five-minute link from World Hub, which answers participants only;
//   3. any other https address (a GIF from the picker): shown as it is.
// An address of kind 1 or 2 is never put in an element as stored, and a signed
// address is held in memory only: never logged, stored or written in a message.

export const MESSENGER_MEDIA_BUCKET = 'messenger_media';
export const UPLOAD_ROUTE = '/api/social/upload-url';
export const EARLIER_ATTACHMENT_ROUTE = '/api/messenger/attachment-url';
export const SIGNED_SOURCE_TTL_SECONDS = 300;
/** A signed source this close to its end is asked for again, not reused. */
export const SIGNED_SOURCE_MARGIN_MS = 60_000;
/** Lookups for one source that the server refused with a wait, before giving up. */
const MAX_LOOKUPS = 3;

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const OBJECT_PATH = new RegExp(`^${UUID}/[^/?#\\\\]+$`, 'i');
const PRIVATE_ADDRESS = new RegExp(
  `/storage/v1/(?:object|render/image)/(?:public|sign|authenticated)/${MESSENGER_MEDIA_BUCKET}/([^?#]+)`,
  'i'
);
const EARLIER_ADDRESS =
  /\/storage\/v1\/(?:object|render\/image)\/(?:public|sign|authenticated)\/social-media\/(messages\/[^?#]+)/i;
const EARLIER_PATH = new RegExp(`^messages/${UUID}/[^/?#\\\\]+$`, 'i');

const decoded = (value) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return '';
  }
};

/** What a stored media address is: { kind: 'private' | 'earlier' | 'outside' | 'none', path? }. */
export function classifyMediaAddress(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  const own = PRIVATE_ADDRESS.exec(raw);
  if (own) {
    const path = decoded(own[1]);
    return OBJECT_PATH.test(path) ? { kind: 'private', path } : { kind: 'none' };
  }
  const earlier = EARLIER_ADDRESS.exec(raw);
  if (earlier) {
    const path = decoded(earlier[1]);
    return EARLIER_PATH.test(path) && !path.includes('..')
      ? { kind: 'earlier', path }
      : { kind: 'none' };
  }
  return /^https:\/\//i.test(raw) ? { kind: 'outside' } : { kind: 'none' };
}

// ---------------------------------------------------------------- sending ---

/** The upload request World Hub accepts for a messenger attachment. */
export function attachmentUploadRequest({ fileName, fileSize, mimeType, conversationId }) {
  return { fileName, fileSize, mimeType, bucket: MESSENGER_MEDIA_BUCKET, conversationId };
}

/**
 * The upload World Hub granted: where to PUT the file and the private address
 * the message stores. Throws the words to show when there is none. An answer
 * without a private address in THIS conversation is refused: a message never
 * carries a public address or a signed one.
 */
export async function readUploadGrant(response, conversationId) {
  const result = (await response.json().catch(() => null)) || {};
  if (response.status === 429) {
    const seconds = Number(result.retryAfter ?? response.headers?.get?.('Retry-After'));
    throw new Error(
      seconds > 0
        ? `Too Many Uploads Right Now. Try Again In ${Math.ceil(seconds)} Seconds`
        : 'Too Many Uploads Right Now. Try Again In A Minute'
    );
  }
  if (!response.ok || !result.success) {
    // World Hub's 4xx answers are written for a person; its 5xx are not.
    const said = response.status >= 400 && response.status < 500 ? result.error : null;
    throw new Error(typeof said === 'string' && said ? said : 'Upload Could Not Be Started');
  }
  const stored = String(result.storedUrl || '');
  const address = classifyMediaAddress(stored);
  const inConversation =
    address.kind === 'private' &&
    address.path.toLowerCase().startsWith(`${String(conversationId).toLowerCase()}/`) &&
    /^https:\/\/[^/?#]+\/storage\/v1\/object\/authenticated\//i.test(stored) &&
    !/[?#]/.test(stored);
  if (!result.signedUrl || !inConversation) throw new Error('Upload Could Not Be Started');
  return { signedUrl: result.signedUrl, storedUrl: stored };
}

// ---------------------------------------------------------------- showing ---

/**
 * Ask for a signed source with the reader's own session. Answers
 * { src, expiresAt }, { retryAfterMs } when refused for pace, or null.
 * Nothing is asked for, or answered to, an account that is no longer current.
 */
export async function signAttachment(
  value,
  { services, actorId, currentActor, now = () => Date.now() }
) {
  const address = classifyMediaAddress(value);
  if (currentActor() !== actorId) return null;
  const askedAt = now();
  let src = null;
  let seconds = SIGNED_SOURCE_TTL_SECONDS;
  if (address.kind === 'private') {
    const { data, error } = await services.supabase.storage
      .from(MESSENGER_MEDIA_BUCKET)
      .createSignedUrl(address.path, SIGNED_SOURCE_TTL_SECONDS);
    if (!error) src = data?.signedUrl;
  } else if (address.kind === 'earlier') {
    const response = await services.request(EARLIER_ATTACHMENT_ROUTE, {
      method: 'POST',
      body: JSON.stringify({ url: value }),
      actorId,
      currentActor,
    });
    const body = (await response.json().catch(() => null)) || {};
    if (response.status === 429) {
      const wait = Number(body.retryAfter ?? response.headers?.get?.('Retry-After'));
      return { retryAfterMs: wait > 0 ? Math.ceil(wait * 1000) : 60_000 };
    }
    if (response.ok && body.success) {
      src = body.signedUrl;
      if (Number(body.expiresIn) > 0) seconds = Number(body.expiresIn);
    }
  }
  if (currentActor() !== actorId || !/^https:\/\//i.test(src || '')) return null;
  return { src, expiresAt: askedAt + seconds * 1000 };
}

/** Whether a signed source is too close to its end to start loading from. */
export const isStaleSource = (source, at = Date.now()) =>
  Boolean(source?.expiresAt) && source.expiresAt - SIGNED_SOURCE_MARGIN_MS <= at;

/**
 * The signed sources of every open dock chat. One lookup per attachment,
 * whoever asks and however often; paced per kind (dockRequestPacing.mjs);
 * reused until a minute before it ends; dropped when nobody waits for it.
 */
export function createAttachmentSources({ pacers, now = () => Date.now() }) {
  const known = new Map(); // key -> { src, expiresAt }
  const lookups = new Map(); // key -> { waiters: Set, running, tries }

  const forgetStale = () => {
    for (const [key, source] of known) if (isStaleSource(source, now())) known.delete(key);
  };

  /** Calls `onAnswer` once with { src, expiresAt } or null. Returns a cancel. */
  function ask({ value, actorId, sign, onAnswer }) {
    const { kind, path } = classifyMediaAddress(value);
    if (!pacers[kind]) {
      onAnswer(null);
      return () => undefined;
    }
    forgetStale();
    // An account never reuses a source another account signed.
    const key = `${actorId}:${kind}:${path}`;
    if (known.has(key)) {
      onAnswer(known.get(key));
      return () => undefined;
    }
    const pacer = pacers[kind];
    let lookup = lookups.get(key);
    const waiter = { sign, onAnswer };
    if (lookup) lookup.waiters.add(waiter);
    else {
      lookup = { waiters: new Set([waiter]), running: false, tries: 0 };
      lookups.set(key, lookup);
      const mine = lookup;
      const run = async () => {
        const [first] = mine.waiters;
        if (!first) return;
        mine.running = true;
        mine.tries += 1;
        let answer = null;
        try {
          answer = await first.sign(value);
        } catch {
          answer = null;
        }
        mine.running = false;
        if (answer?.retryAfterMs) {
          pacer.pauseFor(answer.retryAfterMs);
          if (mine.tries < MAX_LOOKUPS && mine.waiters.size) {
            pacer.schedule(key, run);
            return;
          }
          answer = null;
        }
        if (lookups.get(key) === mine) lookups.delete(key);
        if (answer) known.set(key, answer);
        for (const each of mine.waiters) each.onAnswer(answer);
      };
      pacer.schedule(key, run);
    }
    return () => {
      lookup.waiters.delete(waiter);
      if (lookup.waiters.size || lookup.running || lookups.get(key) !== lookup) return;
      pacer.cancel(key);
      lookups.delete(key);
    };
  }

  return { ask };
}
