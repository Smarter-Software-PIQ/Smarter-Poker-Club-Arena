import MessengerChips from './MessengerChips';
import { PokerAlias } from './PokerAlias';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Minus, X, Maximize2, Send, ImagePlus, Reply, Smile, ThumbsUp } from './DockIcons';
import {
  SMARTER_POKER_SUPPORT_ID,
  classifyOfficialThreadMessage,
  dockFailureText,
  dockName,
  dockAccount,
  dockAccountLabel,
  formatBatchOfficialHandoff,
  formatBugReportHandoff,
  groupOfficialAlertStorms,
  isOfficialBroadcastAccount,
  isOfficialMessengerAccount,
  officialBugReportControls,
  parseOfficialBugReport,
  publishReliabilityIncidentTriage,
  readReliabilityIncidentOnce,
  reliabilityHandoffText,
  reliabilityIncidentBadge,
  reliabilityIncidentControls,
  reliabilityMessageParts,
  subscribeReliabilityIncidentUpdates,
} from './messengerDock.mjs';
import { visibleMessageBoundary, isMessageId, CONTINUITY_PREFIX } from './messengerContinuity.mjs';
import {
  createMessengerSendOperation,
  forgetMessengerSendOperation,
  restoreMessengerSendOperations,
  performMessengerSend,
  takeClearedDraftRevision,
  mergeMessengerPendingMessages,
  reconcileMessengerMessage,
  messengerOperationMessage,
  acknowledgeMessengerSend,
} from './messengerSendOperation.mjs';
import { persistReadWithRetry, readFailureMessage } from './messengerReadRetry.mjs';
import { dockMessageReads, dockReadSaves } from './dockChatPacing.mjs';
import { retryAfterMs } from '../../../lib/requestPacer.mjs';
import { UPLOAD_ROUTE, attachmentUploadRequest, readUploadGrant } from './dockPrivateMedia.mjs';
import { useDockAttachment } from './useDockAttachment';
import DockMediaViewer from './DockMediaViewer';
import DockInvoiceCard from './DockInvoiceCard';
import VipOfferCard from './VipOfferCard';
import { isVipOfferMessage } from './vipOfferMessage';
import { isPayableInvoiceMessage } from './invoiceDisplay.mjs';

const MESSAGE_ROUTES = {
  'get-messages': '/api/messenger/get-messages',
  'mark-read': '/api/messenger/mark-read',
};
const STORAGE_OBJECT =
  /^(https:\/\/[a-z0-9-]+\.supabase\.co)\/storage\/v1\/object\/public\/([^?#]+)$/i;
const HEIC_MIME_RE = /^image\/hei[cf]$/i;
const HEIC_EXT_RE = /\.hei[cf]$/i;
const UPLOAD_EXT_MIME = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  m4v: 'video/x-m4v',
  webm: 'video/webm',
  avi: 'video/x-msvideo',
  '3gp': 'video/3gpp',
  '3g2': 'video/3gpp2',
  hevc: 'video/hevc',
  mkv: 'video/x-matroska',
};
function isVisualMediaKind(kind) {
  return kind === 'image' || kind === 'video' || kind === 'gif';
}
function resolveUploadMedia(file) {
  if (!file) return null;
  let mimeType = String(file.type || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (!mimeType || mimeType === 'application/octet-stream') {
    const ext = String(file.name || '')
      .split('.')
      .pop()
      .toLowerCase();
    mimeType = UPLOAD_EXT_MIME[ext] || '';
  }
  if (!mimeType || mimeType === 'image/svg+xml') return null;
  if (mimeType.startsWith('image/')) return { kind: 'image', mimeType };
  if (mimeType.startsWith('video/')) return { kind: 'video', mimeType };
  return null;
}
const typingBroadcastListeners = new WeakMap();

function isSafeMediaUrl(value) {
  if (typeof value !== 'string') return false;
  const url = value.trim();
  if (!url || url.length > 2048 || /[\s<>"'`\\]/.test(url)) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}
function encodeMessageMedia({ kind, url, caption } = {}) {
  const markers = { image: 'Image', video: 'Video', gif: 'GIF', audio: 'Audio' };
  const marker = markers[kind];
  if (!marker || !isSafeMediaUrl(url)) return null;
  const base = `[${marker}](${url.trim()})`;
  const cleanCaption = typeof caption === 'string' ? caption.replace(/\r\n?/g, '\n').trim() : '';
  return cleanCaption ? `${base} ${cleanCaption}` : base;
}
function mediaThumbnailUrl(url, { kind = 'image', width = 800, quality = 72 } = {}) {
  if (!isSafeMediaUrl(url)) return null;
  if (kind !== 'image') return url;
  const match = STORAGE_OBJECT.exec(url.trim());
  if (!match) return url;
  return `${match[1]}/storage/v1/render/image/public/${match[2]}?width=${width}&quality=${quality}`;
}
function extractMediaDimensions(meta) {
  if (!meta || typeof meta !== 'object') return null;
  const width = Math.round(Number(meta.media_width ?? meta.width));
  const height = Math.round(Number(meta.media_height ?? meta.height));
  if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
  if (width < 16 || height < 16 || width > 16384 || height > 16384) return null;
  const ratio = width / height;
  if (!Number.isFinite(ratio) || ratio < 0.25 || ratio > 4) return null;
  return { width, height, aspectRatio: `${width} / ${height}` };
}
function videoPreviewUrl(url) {
  if (!isSafeMediaUrl(url)) return url;
  const trimmed = url.trim();
  return trimmed.includes('#') ? trimmed : `${trimmed}#t=0.001`;
}
function readDockVideoDimensions(rawFile) {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    const url = URL.createObjectURL(rawFile);
    const video = document.createElement('video');
    let settled = false;
    const done = (dims) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.onloadedmetadata = null;
      video.onerror = null;
      video.removeAttribute('src');
      try {
        video.load();
      } catch {
        /* ignore */
      }
      URL.revokeObjectURL(url);
      resolve(dims);
    };
    const timer = setTimeout(() => done(null), 4000);
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;
    video.onloadedmetadata = () => {
      const width = Math.round(video.videoWidth || 0);
      const height = Math.round(video.videoHeight || 0);
      done(width > 0 && height > 0 ? { width, height } : null);
    };
    video.onerror = () => done(null);
    video.src = url;
  });
}
async function prepareDockUploadFile(rawFile) {
  const resolved = resolveUploadMedia(rawFile);
  if (!resolved) return null;
  const isVideo = resolved.kind === 'video';
  const fileName = rawFile.name || `media_${Date.now()}.${isVideo ? 'mp4' : 'jpg'}`;
  if (isVideo) {
    const dims = await readDockVideoDimensions(rawFile);
    return {
      file: rawFile,
      kind: 'video',
      mimeType: resolved.mimeType,
      fileName,
      width: dims?.width || null,
      height: dims?.height || null,
    };
  }
  const heic = HEIC_MIME_RE.test(resolved.mimeType) || HEIC_EXT_RE.test(fileName);
  let width = null;
  let height = null;
  if (typeof window !== 'undefined' && typeof createImageBitmap === 'function') {
    let bitmap = null;
    try {
      bitmap = await createImageBitmap(rawFile, { imageOrientation: 'from-image' });
    } catch {
      try {
        bitmap = await createImageBitmap(rawFile);
      } catch {
        bitmap = null;
      }
    }
    if (bitmap) {
      try {
        width = bitmap.width || null;
        height = bitmap.height || null;
        if (heic && width > 0 && height > 0) {
          const longest = Math.max(width, height);
          const scale = longest > 3000 ? 3000 / longest : 1;
          const w = Math.max(1, Math.round(width * scale));
          const h = Math.max(1, Math.round(height * scale));
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(bitmap, 0, 0, w, h);
            const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
            canvas.width = 0;
            canvas.height = 0;
            if (blob) {
              const base = fileName.replace(/\.[^.]+$/, '');
              const converted =
                typeof File === 'function'
                  ? new File([blob], `${base}.jpg`, { type: 'image/jpeg' })
                  : blob;
              return {
                file: converted,
                kind: 'image',
                mimeType: 'image/jpeg',
                fileName: `${base}.jpg`,
                width: w,
                height: h,
              };
            }
          }
        }
      } finally {
        if (typeof bitmap.close === 'function') bitmap.close();
      }
    }
  }
  return {
    file: rawFile,
    kind: 'image',
    mimeType: resolved.mimeType,
    fileName,
    width: width > 0 ? Math.round(width) : null,
    height: height > 0 ? Math.round(height) : null,
  };
}
function uploadDockFileWithProgress(
  file,
  signedUrl,
  mimeType,
  { onProgress, signal, timeoutMs } = {}
) {
  return new Promise((resolve, reject) => {
    const createAbort = () => Object.assign(new Error('Upload Cancelled'), { name: 'AbortError' });
    if (signal?.aborted) {
      reject(createAbort());
      return;
    }
    const xhr = new XMLHttpRequest();
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', handleAbort);
      fn(value);
    };
    const handleAbort = () => {
      try {
        xhr.abort();
      } catch {
        /* ignore */
      }
      finish(reject, createAbort());
    };
    const timer = setTimeout(() => {
      try {
        xhr.abort();
      } catch {
        /* ignore */
      }
      finish(reject, new Error('Upload Timed Out'));
    }, timeoutMs);
    signal?.addEventListener('abort', handleAbort, { once: true });
    xhr.open('PUT', signedUrl, true);
    xhr.setRequestHeader('Content-Type', mimeType);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        onProgress?.(Math.max(0, Math.min(99, Math.round((event.loaded / event.total) * 100))));
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(100);
        finish(resolve, null);
      } else {
        finish(reject, new Error('Upload Did Not Complete'));
      }
    };
    xhr.onerror = () => finish(reject, new Error('Upload Did Not Complete'));
    xhr.onabort = () => finish(reject, createAbort());
    xhr.send(file);
  });
}
const DOCK_URL_SPLIT_RE = /(https?:\/\/[^\s<>"')\]}]+)/g;
const DOCK_URL_TEST_RE = /^https?:\/\/[^\s<>"')\]}]+$/i;

function renderDockBodyWithLinks(body) {
  if (typeof body !== 'string' || !body.includes('http')) return body;
  const parts = body.split(DOCK_URL_SPLIT_RE);
  if (parts.length <= 1) return body;
  return parts.map((part, index) =>
    DOCK_URL_TEST_RE.test(part) ? (
      <a
        key={`url-${index}`}
        className="dock-message-link"
        href={part}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(event) => event.stopPropagation()}
      >
        {part}
      </a>
    ) : (
      part
    )
  );
}

function extractReplyPrefix(content) {
  if (typeof content !== 'string') return { replyQuote: null, body: '' };
  const match = /^\[REPLY:([^\]]+)\]\s*/.exec(content);
  if (!match) return { replyQuote: null, body: content };
  return { replyQuote: match[1].trim(), body: content.slice(match[0].length) };
}
function stripForwardPrefix(content) {
  if (typeof content !== 'string') return '';
  let text = content.trim();
  while (text.startsWith('[Forwarded] ')) {
    text = text.slice('[Forwarded] '.length).trim();
  }
  return text;
}
function safeMedia(content) {
  if (typeof content !== 'string') return null;
  let text = extractReplyPrefix(content).body.trim();
  let forwarded = false;
  while (text.startsWith('[Forwarded] ')) {
    forwarded = true;
    text = text.slice('[Forwarded] '.length).trim();
  }
  text = text.replace(/^[\p{Extended_Pictographic}\u{FE0F}\u{200D}\s]+/u, '');
  const match =
    /^\[(Image|Video|GIF|Audio)\]\((https:\/\/[^\s)]+)\)(?:\|dur:(\d+(?:\.\d+)?))?/i.exec(text);
  if (!match) return null;
  return {
    kind: match[1].toLowerCase(),
    url: match[2],
    caption: text.slice(match[0].length).trim(),
    forwarded,
  };
}
function formatReplyQuote(content, maxLength = 80) {
  const raw = extractReplyPrefix(String(content || '')).body.trim();
  if (!raw) return 'Attachment';
  const media = safeMedia(raw);
  const labels = { image: 'Photo', video: 'Video', gif: 'GIF', audio: 'Voice Message' };
  const summary = media
    ? media.caption
      ? `${labels[media.kind] || 'Attachment'}: ${media.caption}`
      : labels[media.kind] || 'Attachment'
    : stripForwardPrefix(raw);
  const safe = summary
    .replace(/[\r\n]+/g, ' ')
    .replace(/\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!safe) return 'Attachment';
  return maxLength > 0 && safe.length > maxLength ? safe.slice(0, maxLength).trimEnd() : safe;
}
// The room a photo or video will take once its source arrives (360px is the
// height limit in MessengerDock.css), so the chat does not jump.
function mediaRoom(dimensions) {
  if (!dimensions) return { width: 160, height: 120 };
  const { width, height, aspectRatio } = dimensions;
  return { width: Math.min(width, Math.round((360 * width) / height)), aspectRatio };
}
function AttachmentUnavailable({ onRetry }) {
  return (
    <button
      type="button"
      className="dock-media-fallback"
      data-attachment-state="unavailable"
      onClick={onRetry}
    >
      Attachment Unavailable · Tap To Try Again
    </button>
  );
}
function DockAudio({ url, owner }) {
  const { ref, src, status, renew } = useDockAttachment(url, owner);
  const resume = useRef(null);
  if (status === 'pending')
    return (
      <span ref={ref} aria-busy="true" data-attachment-state="pending">
        Voice Message
      </span>
    );
  if (!src) return <AttachmentUnavailable onRetry={renew} />;
  return (
    <audio
      src={src}
      controls
      onError={(event) => renewPlayer(event.currentTarget, renew, resume)}
      onLoadedMetadata={(event) => resumePlayer(event.currentTarget, resume)}
    />
  );
}
// A player whose link ended keeps its place: a new link, the same moment.
function renewPlayer(player, renew, resume) {
  const place = { at: player.currentTime || 0, playing: !player.paused };
  if (!renew()) return false;
  resume.current = place;
  return true;
}
function resumePlayer(player, resume) {
  const place = resume.current;
  resume.current = null;
  if (!place) return;
  if (place.at > 0) player.currentTime = place.at;
  if (place.playing) player.play()?.catch?.(() => undefined);
}
function DockMedia({ media, dimensions = null, replyQuote, owner }) {
  const { ref, src, status, renew } = useDockAttachment(media.url, owner);
  const resume = useRef(null);
  const [failed, setFailed] = useState(false);
  const [fitted, setFitted] = useState(true);
  const [viewing, setViewing] = useState(false);
  useEffect(() => {
    setFailed(false);
    setFitted(true);
    setViewing(false);
  }, [media.url]);
  const replyEl = replyQuote ? <div className="dock-reply-quote">{replyQuote}</div> : null;
  const forwardedEl = media.forwarded ? (
    <div className="dock-media-forwarded">Forwarded</div>
  ) : null;
  const captionEl = media.caption ? (
    <div className="dock-media-caption">{media.caption}</div>
  ) : null;
  const hasChrome = Boolean(replyQuote || media.forwarded || media.caption);
  const label =
    media.kind === 'video' ? 'Video' : media.kind === 'gif' ? 'GIF' : 'Photo Attachment';
  const framed = (body) => (
    <>
      {replyEl}
      {forwardedEl}
      {body}
      {captionEl}
    </>
  );
  if (status === 'pending') {
    return framed(
      <div
        ref={ref}
        className="dock-media-stage"
        role="img"
        aria-label={`Loading ${label}`}
        aria-busy="true"
        data-attachment-state="pending"
        style={{ ...mediaRoom(dimensions), maxWidth: '100%', maxHeight: 360 }}
      />
    );
  }
  if (!src) return framed(<AttachmentUnavailable onRetry={renew} />);
  if (failed) {
    return framed(
      <a
        className="dock-media-fallback"
        href={src}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(event) => {
          // A link that ended opens nothing: get a new one and try here again.
          if (!renew()) return;
          event.preventDefault();
          setFailed(false);
        }}
      >
        <span aria-hidden="true">📎</span>
        <span>{media.kind === 'video' ? 'Video' : 'Photo'} · Tap To Open</span>
      </a>
    );
  }
  if (media.kind === 'video') {
    return framed(
      <div className="dock-media-stage dock-media-stage-video">
        <video
          src={videoPreviewUrl(src) || src}
          width={dimensions?.width}
          height={dimensions?.height}
          style={dimensions?.aspectRatio ? { aspectRatio: dimensions.aspectRatio } : undefined}
          controls
          playsInline
          preload="metadata"
          onError={(event) => {
            if (!renewPlayer(event.currentTarget, renew, resume)) setFailed(true);
          }}
          onLoadedMetadata={(event) => resumePlayer(event.currentTarget, resume)}
        />
      </div>
    );
  }
  const shown = fitted ? mediaThumbnailUrl(src, { kind: media.kind }) || src : src;
  return (
    <>
      {framed(
        <div className={`dock-media-stage ${hasChrome ? 'dock-media-stage-framed' : ''}`}>
          <img
            src={shown}
            alt={label}
            width={dimensions?.width}
            height={dimensions?.height}
            style={dimensions?.aspectRatio ? { aspectRatio: dimensions.aspectRatio } : undefined}
            loading="lazy"
            decoding="async"
            onError={() => {
              if (shown !== src) setFitted(false);
              else if (!renew()) setFailed(true);
            }}
            onClick={(event) => {
              event.stopPropagation();
              renew();
              setViewing(true);
            }}
          />
        </div>
      )}
      {viewing && <DockMediaViewer url={src} label={label} onClose={() => setViewing(false)} />}
    </>
  );
}
async function copyDockText(value) {
  const textValue = typeof value === 'string' ? value : '';
  if (!textValue) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(textValue);
      return true;
    }
  } catch {
    /* fallback below */
  }
  if (typeof document === 'undefined') return false;
  const area = document.createElement('textarea');
  area.value = textValue;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  document.body.removeChild(area);
  return ok;
}
function DockBugScreenshot({ url, owner }) {
  const isDirectHttps =
    typeof url === 'string' && /^https:\/\//i.test(url) && !/\/messenger_media\//i.test(url);
  const { ref, src: signedSrc, status } = useDockAttachment(isDirectHttps ? '' : url, owner);
  const [viewing, setViewing] = useState(false);
  const resolvedSrc = isDirectHttps ? url : signedSrc;
  if (!url) return null;
  if (!isDirectHttps && status === 'pending') {
    return (
      <div ref={ref} className="dock-official-screenshot-pending">
        Loading Screenshot...
      </div>
    );
  }
  if (!resolvedSrc) return null;
  return (
    <div className="dock-official-screenshot">
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          setViewing(true);
        }}
      >
        <img src={resolvedSrc} alt="Bug Report Screenshot" loading="lazy" />
      </button>
      {viewing && (
        <DockMediaViewer
          url={resolvedSrc}
          label="Bug Report Screenshot"
          onClose={() => setViewing(false)}
        />
      )}
    </div>
  );
}
function DockOfficialCard({
  message,
  actorId,
  conversationId,
  mediaOwner,
  supabaseClient,
  onOpenPath,
  occurrenceCount = 1,
  earlierOccurrences = null,
  statusOverride = null,
  onTriageIncident = null,
  onResolveBug = null,
  onIncidentStatusLoaded = null,
}) {
  const incident = reliabilityIncidentControls(message);
  const bug = !incident ? officialBugReportControls(message) : null;
  const parsedBug = bug ? parseOfficialBugReport(message) : null;
  const content = message.content || message.text || '';
  const parts = reliabilityMessageParts(content);
  const [incidentResult, setIncidentResult] = useState(null);
  const [copiedKey, setCopiedKey] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [showEarlier, setShowEarlier] = useState(false);
  const [canShare, setCanShare] = useState(false);
  const [actionBusy, setActionBusy] = useState('');
  const copyTimer = useRef(null);
  const onLoadedRef = useRef(onIncidentStatusLoaded);
  onLoadedRef.current = onIncidentStatusLoaded;

  useEffect(() => {
    setCanShare(typeof navigator !== 'undefined' && typeof navigator.share === 'function');
    return () => clearTimeout(copyTimer.current);
  }, []);

  useEffect(() => {
    let alive = true;
    setIncidentResult(null);
    if (incident?.incidentId && supabaseClient) {
      readReliabilityIncidentOnce(supabaseClient, incident.incidentId).then((res) => {
        if (!alive) return;
        setIncidentResult(res);
        const computed = reliabilityIncidentBadge(res, message.media_metadata);
        if (computed) onLoadedRef.current?.(message.id, computed.state, res);
      });
    }
    const unsub = incident?.incidentId
      ? subscribeReliabilityIncidentUpdates((update) => {
          if (!alive || update.incidentId !== incident.incidentId) return;
          onLoadedRef.current?.(message.id, update.triageState, null);
          if (supabaseClient) {
            readReliabilityIncidentOnce(supabaseClient, incident.incidentId).then((res) => {
              if (alive) setIncidentResult(res);
            });
          }
        })
      : () => {};
    return () => {
      alive = false;
      unsub();
    };
  }, [incident?.incidentId, message.id, message.media_metadata, supabaseClient]);

  if (!incident && !bug) return null;

  const computedIncidentBadge = incident
    ? reliabilityIncidentBadge(incidentResult, message.media_metadata)
    : null;
  const isResolvedBug = Boolean(statusOverride === 'resolved' || parsedBug?.resolved);
  const badge = incident
    ? statusOverride
      ? {
          state: statusOverride,
          label:
            statusOverride === 'resolved'
              ? 'Resolved'
              : statusOverride === 'claimed'
                ? 'Claimed'
                : 'Open',
        }
      : computedIncidentBadge
    : {
        state: isResolvedBug ? 'resolved' : 'open',
        label: isResolvedBug ? 'Resolved' : 'Open',
      };
  const bodyText = parsedBug ? parsedBug.description || parts.body : parts.body;
  const lines = bodyText ? bodyText.split('\n') : [];
  const autoCollapsed = Boolean(incident && badge?.state === 'resolved' && !expanded);
  const clamped = !autoCollapsed && !expanded && lines.length > 16;
  const shownBody = clamped ? lines.slice(0, 16).join('\n') : bodyText;
  const earlierList = Array.isArray(earlierOccurrences) ? earlierOccurrences : [];

  const triggerCopy = async (key, textValue) => {
    const ok = await copyDockText(textValue);
    if (ok) {
      setCopiedKey(key);
      clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopiedKey(''), 3000);
    }
  };

  const handoffPayload = () =>
    incident ? reliabilityHandoffText(incidentResult, content) : formatBugReportHandoff(message);

  const openHref = incident?.href || bug?.queueHref || null;

  return (
    <div
      className="dock-official-card"
      data-testid={incident ? 'dock-incident-card' : 'dock-bug-card'}
    >
      <div className="dock-official-card-head">
        <strong>
          {parsedBug?.subject && parsedBug.subject !== 'No Subject'
            ? parsedBug.subject
            : parts.label}
        </strong>
        <span className="dock-official-pills">
          {occurrenceCount > 1 && (
            <span className="dock-official-count">{`x${occurrenceCount}`}</span>
          )}
          {badge && (
            <span className={`dock-official-pill dock-official-pill-${badge.state}`}>
              {badge.label}
            </span>
          )}
        </span>
      </div>
      {parsedBug && (parsedBug.reference || parsedBug.priority || parsedBug.page) && (
        <div className="dock-official-meta">
          {parsedBug.priority && <span>{parsedBug.priority.toUpperCase()}</span>}
          {parsedBug.reference && <span>{parsedBug.reference}</span>}
          {parsedBug.page && <span>{parsedBug.page}</span>}
        </div>
      )}
      <div className="dock-official-actions">
        {openHref && (
          <a
            href={openHref}
            className="dock-official-btn"
            onClick={(event) => {
              if (incident?.incidentId && conversationId && typeof window !== 'undefined') {
                try {
                  window.sessionStorage.setItem(
                    'sp:last-incident-origin',
                    JSON.stringify({
                      incidentId: incident.incidentId,
                      conversationId,
                      messageId: message.id,
                      at: Date.now(),
                    })
                  );
                } catch {
                  /* ignore */
                }
              }
              if (typeof onOpenPath === 'function') {
                event.preventDefault();
                onOpenPath(openHref);
              }
            }}
          >
            {incident ? 'Open Incident' : 'Open Queue'}
          </a>
        )}
        <button
          type="button"
          className="dock-official-btn"
          onClick={() => void triggerCopy('handoff', handoffPayload())}
        >
          {copiedKey === 'handoff'
            ? 'Handoff Copied'
            : incident
              ? 'Copy Agent Handoff'
              : 'Copy AI Handoff'}
        </button>
        {bug && (
          <button
            type="button"
            className="dock-official-btn"
            onClick={() => void triggerCopy('raw', content)}
          >
            {copiedKey === 'raw' ? 'Report Copied' : 'Copy Report'}
          </button>
        )}
        {canShare && (
          <button
            type="button"
            className="dock-official-btn"
            onClick={() => {
              const payload = handoffPayload();
              if (payload)
                void navigator
                  .share({ title: 'Smarter.Poker Alert', text: payload })
                  .catch(() => {});
            }}
          >
            Share
          </button>
        )}
        {incident?.incidentId &&
          typeof onTriageIncident === 'function' &&
          badge?.state !== 'claimed' &&
          badge?.state !== 'resolved' && (
            <button
              type="button"
              className="dock-official-btn"
              disabled={Boolean(actionBusy)}
              onClick={async () => {
                setActionBusy('claim');
                try {
                  await onTriageIncident({
                    messageId: message.id,
                    incidentId: incident.incidentId,
                    triageState: 'claimed',
                  });
                } finally {
                  setActionBusy('');
                }
              }}
            >
              {actionBusy === 'claim' ? 'Claiming...' : 'Claim'}
            </button>
          )}
        {incident?.incidentId &&
          typeof onTriageIncident === 'function' &&
          badge?.state !== 'resolved' && (
            <button
              type="button"
              className="dock-official-btn dock-official-btn-resolve"
              disabled={Boolean(actionBusy)}
              onClick={async () => {
                setActionBusy('resolve');
                try {
                  await onTriageIncident({
                    messageId: message.id,
                    incidentId: incident.incidentId,
                    triageState: 'resolved',
                  });
                } finally {
                  setActionBusy('');
                }
              }}
            >
              {actionBusy === 'resolve' ? 'Resolving...' : 'Resolve'}
            </button>
          )}
        {parsedBug?.reporterUserId && parsedBug.reporterUserId !== actorId && (
          <a
            href={`/hub/messenger?compose=true&uid=${encodeURIComponent(parsedBug.reporterUserId)}`}
            className="dock-official-btn"
            onClick={(event) => {
              const dmHref = `/hub/messenger?compose=true&uid=${encodeURIComponent(parsedBug.reporterUserId)}`;
              if (typeof onOpenPath === 'function') {
                event.preventDefault();
                onOpenPath(dmHref);
              }
            }}
          >
            Message Reporter
          </a>
        )}
        {parsedBug?.sourceTable &&
          parsedBug?.sourceId &&
          typeof onResolveBug === 'function' &&
          !isResolvedBug && (
            <>
              <button
                type="button"
                className="dock-official-btn dock-official-btn-resolve"
                disabled={Boolean(actionBusy)}
                onClick={async () => {
                  setActionBusy('resolve');
                  try {
                    await onResolveBug({
                      messageId: message.id,
                      sourceTable: parsedBug.sourceTable,
                      sourceId: parsedBug.sourceId,
                      notifyReporter: false,
                    });
                  } finally {
                    setActionBusy('');
                  }
                }}
              >
                {actionBusy === 'resolve' ? 'Resolving...' : 'Resolve Ticket'}
              </button>
              {parsedBug.reporterUserId && parsedBug.reporterUserId !== actorId && (
                <button
                  type="button"
                  className="dock-official-btn dock-official-btn-resolve"
                  disabled={Boolean(actionBusy)}
                  onClick={async () => {
                    setActionBusy('notify');
                    try {
                      await onResolveBug({
                        messageId: message.id,
                        sourceTable: parsedBug.sourceTable,
                        sourceId: parsedBug.sourceId,
                        notifyReporter: true,
                      });
                    } finally {
                      setActionBusy('');
                    }
                  }}
                >
                  {actionBusy === 'notify' ? 'Resolving...' : 'Resolve & Notify'}
                </button>
              )}
            </>
          )}
      </div>
      {autoCollapsed ? (
        <button type="button" className="dock-official-toggle" onClick={() => setExpanded(true)}>
          Resolved Incident · Show Full Details
        </button>
      ) : (
        <>
          {shownBody && <div className="dock-official-body">{shownBody}</div>}
          {(lines.length > 16 || (incident && badge?.state === 'resolved')) && (
            <button
              type="button"
              className="dock-official-toggle"
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? 'Collapse Report' : `Show Full Report (${lines.length} Lines)`}
            </button>
          )}
        </>
      )}
      {parsedBug?.screenshotUrl && (
        <DockBugScreenshot url={parsedBug.screenshotUrl} owner={mediaOwner} />
      )}
      {earlierList.length > 0 && (
        <div className="dock-official-storm">
          <button
            type="button"
            className="dock-official-toggle"
            onClick={() => setShowEarlier((v) => !v)}
          >
            {showEarlier
              ? `Hide ${earlierList.length} Earlier`
              : incident
                ? `${earlierList.length} Earlier ${earlierList.length === 1 ? 'Update' : 'Updates'}`
                : `${earlierList.length} Earlier ${earlierList.length === 1 ? 'Report' : 'Reports'} On This Page`}
          </button>
          {showEarlier && (
            <div className="dock-official-storm-list">
              {earlierList.map((oldMsg) => (
                <div key={oldMsg.id} className="dock-official-storm-item">
                  <small>{new Date(oldMsg.created_at).toLocaleString()}</small>
                  <div>{(oldMsg.content || '').slice(0, 260)}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
export default function MessengerChat({
  actorId,
  identity,
  conversation,
  services,
  continuityOwner,
  onMinimize,
  onClose,
  onRead,
}) {
  const id = conversation.id;
  const [messages, setMessages] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [sendProblem, setSendProblem] = useState('');
  const [typing, setTyping] = useState(false);
  const [engaged, setEngaged] = useState(false);
  const [older, setOlder] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(null);
  const [pendingMedia, setPendingMedia] = useState(null);
  const [dragOver, setDragOver] = useState(false);
  const [newAvailable, setNewAvailable] = useState(false);
  const [emojis, setEmojis] = useState(false);
  const [officialFilter, setOfficialFilter] = useState('all');
  const [officialStatusById, setOfficialStatusById] = useState({});
  const [clearingResolved, setClearingResolved] = useState(false);
  const [batchCopied, setBatchCopied] = useState(false);
  const [recordClub, setRecordClub] = useState(null);
  const incidentResultsRef = useRef({});
  const syncedTicketKeysRef = useRef(new Set());
  const batchCopyTimerRef = useRef(null);
  const uploadAbort = useRef(null);
  const pendingPreviewUrl = useRef(null);
  const mounted = useRef(true);
  const sequence = useRef(0);
  const scroll = useRef(null);
  const composer = useRef(null);
  const file = useRef(null);
  const nearBottom = useRef(true);
  const channel = useRef(null);
  const typingTimer = useRef(null);
  const typingSent = useRef(0);
  const readThrough = useRef(null);
  const reading = useRef(false);
  const hasLoaded = useRef(false);
  const ops = useRef(new Map());
  const request = async (path, body) => {
    const response = await services.request(MESSAGE_ROUTES[path], {
      method: 'POST',
      body: JSON.stringify(body),
      actorId,
      currentActor: () => identity.current,
    });
    // A refusal from a proxy may not be JSON; its status still decides.
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.success !== true)
      throw Object.assign(new Error(data.error || 'Messages Are Unavailable'), {
        status: response.status,
        retryAfter: data.retryAfter ?? response.headers?.get?.('Retry-After'),
      });
    return data;
  };
  const current = () => mounted.current && identity.current === actorId;
  const paceKey = `${actorId}:${id}`;
  const continuity = useMemo(() => {
    let storage = null;
    try {
      storage = window.localStorage;
    } catch {
      /* Controller reports the failure. */
    }
    // The owner announces this controller's saves and ignores its own
    // announcements, delays and flushes its saves, and quietly resends an
    // automatic save the server refused (dockContinuityOwner.mjs).
    return continuityOwner.get(actorId, conversation.dockWorkspace || { workspace: 'social' }, {
      storage,
      broadcast: services.broadcastSync,
      listen: services.listenBroadcast,
      request: async (body) => {
        const response = await services.request('/api/messenger/continuity', {
          method: 'POST',
          body: JSON.stringify(body),
          actorId,
          currentActor: () => identity.current,
          // A save made on leaving must survive the tab closing.
          ...(body?.action === 'write' ? { keepalive: true } : {}),
        });
        // A refusal from a proxy may not be JSON; its status still decides.
        let data = null;
        try {
          data = await response.json();
        } catch {
          data = { success: false, error: 'Change Could Not Be Saved' };
        }
        return { ok: response.ok, status: response.status, body: data };
      },
    });
  }, [actorId, id, services, continuityOwner]);
  const draft = continuity.state(id).draft;
  const editDraft = (text) => {
    // Saved to the account after a pause in typing (continuityPacing.mjs).
    continuityOwner.edit(continuity, id, 'draft', {
      text,
      replyToId: continuity.state(id).draft.replyToId,
    });
  };
  const load = useCallback(
    async (before = null, anchor = null, onRefused = null) => {
      const requestSequence = ++sequence.current;
      const previousHeight = scroll.current?.scrollHeight || 0;
      const position = continuity.state(id).position;
      const boundary = visibleMessageBoundary(scroll.current);
      const anchorId =
        anchor ||
        (!hasLoaded.current && isMessageId(position.messageId) ? position.messageId : null);
      const offset =
        boundary?.first === anchorId
          ? boundary.offset
          : position.messageId === anchorId
            ? position.offset
            : 0;
      try {
        const data = await request('get-messages', {
          conversationId: id,
          limit: 50,
          ...(before
            ? { before: before.created_at, beforeId: before.id }
            : anchorId
              ? { anchorMessageId: anchorId }
              : {}),
        });
        if (!current() || sequence.current !== requestSequence || !Array.isArray(data.messages))
          return;
        setMessages((previous) => {
          let next = before ? previous : [];
          for (const message of data.messages) next = reconcileMessengerMessage(next, message);
          for (const operation of ops.current.values()) {
            const receipt = data.messages.find(
              (message) =>
                message.request_id === operation.requestId && message.sender_id === actorId
            );
            if (receipt) acknowledgeMessengerSend(operation, receipt, window.localStorage);
          }
          next = mergeMessengerPendingMessages(next, [...ops.current.values()], actorId, id);
          return next.sort(
            (a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)
          );
        });
        hasLoaded.current = true;
        setOlder(data.hasOlder === true || data.messages.length === 50);
        setError('');
        requestAnimationFrame(() => {
          if (!current() || !scroll.current) return;
          if (anchorId) {
            const row = scroll.current.querySelector(`[data-message-id="${anchorId}"]`);
            if (row)
              scroll.current.scrollTop +=
                row.getBoundingClientRect().top -
                scroll.current.getBoundingClientRect().top -
                offset;
          } else if (before)
            scroll.current.scrollTop += scroll.current.scrollHeight - previousHeight;
          else if (nearBottom.current) {
            const rows = [...scroll.current.querySelectorAll('[data-message-id]')];
            const lastRow = rows.at(-1);
            if (
              lastRow &&
              lastRow.getBoundingClientRect().height > scroll.current.clientHeight * 0.75
            ) {
              scroll.current.scrollTop +=
                lastRow.getBoundingClientRect().top -
                scroll.current.getBoundingClientRect().top -
                8;
              nearBottom.current = false;
            } else {
              scroll.current.scrollTop = scroll.current.scrollHeight;
            }
          }
        });
      } catch (failure) {
        if (current() && sequence.current === requestSequence) {
          // "Too many requests" to a re-read nobody asked for is not shown:
          // the caller waits out the refusal and reads again.
          if (onRefused && failure.status === 429) {
            onRefused(failure);
            return;
          }
          if ([401, 403, 404].includes(failure.status)) setMessages([]);
          setError(dockFailureText(failure));
        }
      } finally {
        if (current() && sequence.current === requestSequence) setLoading(false);
      }
    },
    [actorId, id, services]
  );

  useEffect(() => {
    mounted.current = true;
    try {
      const pending = restoreMessengerSendOperations(window.localStorage, actorId).filter(
        (operation) => operation.conversationId === id
      );
      ops.current = new Map(pending.map((operation) => [operation.requestId, operation]));
    } catch {
      /* A new send will explicitly report missing durable storage. */
    }
    void continuity.read(id).then(() => {
      if (current()) void load();
    });
    // Re-reads nobody asked for (a realtime row, a return to the tab) are
    // paced across every open chat: dockChatPacing.mjs.
    const reread = () =>
      dockMessageReads.schedule(paceKey, () => {
        if (!current()) return undefined;
        const anchor = !nearBottom.current ? visibleMessageBoundary(scroll.current)?.first : null;
        return load(null, anchor, (failure) => {
          dockMessageReads.pauseFor(retryAfterMs(failure));
          reread();
        });
      });
    const refresh = (payload) => {
      if (!current()) return;
      if (payload?.eventType === 'UPDATE' && isMessageId(payload.new?.id)) {
        setMessages((previous) =>
          previous.some((m) => m.id === payload.new.id)
            ? reconcileMessengerMessage(previous, payload.new)
            : previous
        );
      } else if (payload?.eventType === 'DELETE' && isMessageId(payload.old?.id)) {
        setMessages((previous) => previous.filter((m) => m.id !== payload.old.id));
      }
      if (payload?.eventType === 'INSERT' && !nearBottom.current) {
        dockMessageReads.cancel(paceKey);
        setNewAvailable(true);
        return;
      }
      reread();
    };
    const CHAT_RECONNECT_STEPS = [1500, 3000, 6000, 12000, 30000];
    let activeRealtime = null;
    let reconnectTimer = null;
    let reconnectAttempt = 0;
    let hasSubscribedOnce = false;
    let hadRealtimeDisconnect = false;
    let disposed = false;

    const connectConversationChannel = () => {
      if (disposed || !current()) return;
      const instanceSuffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
      const realtime = services.supabase.channel(
        `dock-conversation:${actorId}:${id}:${instanceSuffix}`
      );
      activeRealtime = realtime;
      realtime
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'social_messages',
            filter: `conversation_id=eq.${id}`,
          },
          refresh
        )
        .subscribe((status) => {
          if (disposed || activeRealtime !== realtime) return;
          if (status === 'SUBSCRIBED' && current()) {
            const isInitialCleanSubscribe = !hasSubscribedOnce && !hadRealtimeDisconnect;
            hasSubscribedOnce = true;
            hadRealtimeDisconnect = false;
            reconnectAttempt = 0;
            if (!isInitialCleanSubscribe) reread();
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
            hadRealtimeDisconnect = true;
            realtime.__retiredByRealtimeFailure = true;
            activeRealtime = null;
            try {
              realtime.unsubscribe?.();
            } catch {
              /* retiring failed chat channel */
            }
            services.supabase.removeChannel(realtime);
            const delay =
              CHAT_RECONNECT_STEPS[Math.min(reconnectAttempt, CHAT_RECONNECT_STEPS.length - 1)];
            reconnectAttempt += 1;
            clearTimeout(reconnectTimer);
            reconnectTimer = setTimeout(connectConversationChannel, delay);
          }
        });
    };
    connectConversationChannel();
    const rawLive = services.supabase.channel(`typing:${id}`);
    const liveWasJoined = rawLive?.state === 'joined' || rawLive?.state === 'joining';
    const onTyping = (event) => {
      if (!current() || event.payload?.userId === actorId) return;
      setTyping(true);
      clearTimeout(typingTimer.current);
      typingTimer.current = setTimeout(() => {
        if (current()) setTyping(false);
      }, 3000);
    };
    const onReadReceipt = (event) => {
      const payload = event.payload;
      if (
        !current() ||
        payload?.readerId === actorId ||
        payload?.conversationId !== id ||
        !Number.isFinite(Date.parse(payload.readThrough))
      )
        return;
      setMessages((previous) =>
        previous.map((message) =>
          message.sender_id === actorId &&
          Date.parse(message.created_at) <= Date.parse(payload.readThrough)
            ? { ...message, is_read: true, status: 'read' }
            : message
        )
      );
    };
    let liveListeners = typingBroadcastListeners.get(rawLive);
    if (!liveListeners) {
      liveListeners = { typing: new Set(), readReceipt: new Set(), ownedByDock: !liveWasJoined };
      typingBroadcastListeners.set(rawLive, liveListeners);
      const activeLiveListeners = liveListeners;
      rawLive
        .on('broadcast', { event: 'typing' }, (event) => {
          for (const listener of [...activeLiveListeners.typing]) listener(event);
        })
        .on('broadcast', { event: 'read_receipt' }, (event) => {
          for (const listener of [...activeLiveListeners.readReceipt]) listener(event);
        });
    } else if (!liveWasJoined) {
      liveListeners.ownedByDock = true;
    }
    liveListeners.typing.add(onTyping);
    liveListeners.readReceipt.add(onReadReceipt);
    const live = rawLive;
    if (!liveWasJoined) live.subscribe();
    channel.current = live;
    // Leaving saves what is still waiting: the draft's last words and the
    // reading position. Hiding the tab is leaving: phones often never fire
    // pagehide.
    const leaving = () => continuityOwner.flush(continuity, id);
    const returned = () => {
      if (document.visibilityState === 'hidden') {
        leaving();
        return;
      }
      if (document.visibilityState === 'visible') {
        if (!activeRealtime && !disposed) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
          connectConversationChannel();
        }
        // The tab's return fires visibilitychange and focus together: one read.
        reread();
        void continuity.read(id);
      }
    };
    const stored = (event) => {
      if (event.key === `${CONTINUITY_PREFIX}${actorId}:${id}`) continuity.acceptLocal(id);
    };
    const stop = continuityOwner.subscribe(continuity, id);
    document.addEventListener('visibilitychange', returned);
    window.addEventListener('online', returned);
    window.addEventListener('focus', returned);
    window.addEventListener('storage', stored);
    window.addEventListener('pagehide', leaving);
    return () => {
      // Closing or minimising the chat.
      leaving();
      mounted.current = false;
      ++sequence.current;
      if (uploadAbort.current) {
        try {
          uploadAbort.current.abort();
        } catch {
          /* unmounting */
        }
      }
      if (pendingPreviewUrl.current) {
        URL.revokeObjectURL(pendingPreviewUrl.current);
        pendingPreviewUrl.current = null;
      }
      dockMessageReads.cancel(paceKey);
      dockReadSaves.cancel(paceKey);
      clearTimeout(typingTimer.current);
      disposed = true;
      clearTimeout(reconnectTimer);
      stop();
      if (activeRealtime) {
        services.supabase.removeChannel(activeRealtime);
        activeRealtime = null;
      }
      liveListeners.typing.delete(onTyping);
      liveListeners.readReceipt.delete(onReadReceipt);
      if (
        liveListeners.typing.size === 0 &&
        liveListeners.readReceipt.size === 0 &&
        liveListeners.ownedByDock
      ) {
        liveListeners.ownedByDock = false;
        services.supabase.removeChannel(live);
      }
      channel.current = null;
      document.removeEventListener('visibilitychange', returned);
      window.removeEventListener('online', returned);
      window.removeEventListener('focus', returned);
      window.removeEventListener('storage', stored);
      window.removeEventListener('pagehide', leaving);
    };
  }, [actorId, id, services, continuity, continuityOwner, load]);

  // What is on screen has been read. The receipt is "read through the newest
  // visible message", so it is saved once per pause, never once per message,
  // and every open chat shares one budget (dockChatPacing.mjs).
  const markVisible = useCallback(() => {
    if (!engaged || !current() || document.visibilityState !== 'visible') return;
    const boundary = visibleMessageBoundary(scroll.current);
    if (!boundary || boundary.last === readThrough.current) return;
    dockReadSaves.schedule(paceKey, () => saveRead.current());
  }, [engaged, actorId, id, services]);
  const saveRead = useRef(null);
  saveRead.current = async () => {
    if (!engaged || !current() || reading.current || document.visibilityState !== 'visible') return;
    const boundary = visibleMessageBoundary(scroll.current);
    if (!boundary || boundary.last === readThrough.current) return;
    reading.current = true;
    let confirmed = false;
    let refused = false;
    try {
      const saved = await persistReadWithRetry(
        () =>
          request('mark-read', {
            conversationId: id,
            throughMessageId: boundary.last,
            // The dock's inbox shows one row per invoice issuer; reading it
            // reads that issuer's other per-club threads too, or the unread
            // count would stay lit.
            includeIssuerThreads: true,
          }),
        { stillWanted: () => current() && document.visibilityState === 'visible' }
      );
      if (!saved.ok) {
        // World Hub said "too many": nothing is shown and nothing is sent
        // inside the refused window. The receipt is saved after it.
        if (Number(saved.error?.status) === 429) {
          dockReadSaves.pauseFor(retryAfterMs(saved.error));
          refused = true;
        } else if (!saved.abandoned && current()) setError(readFailureMessage(saved.error));
        return;
      }
      const result = saved.value;
      if (identity.current !== actorId) return;
      // The acknowledged read still refreshes badges if this panel was
      // minimized while the request was in flight. No unmounted UI write.
      services.broadcastSync('smarter_poker_unread_sync', 'refresh_unread');
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('sp:messenger-read-updated', {
            detail: { conversationId: id, throughMessageId: boundary.last },
          })
        );
      }
      if (!mounted.current) return;
      readThrough.current = boundary.last;
      confirmed = true;
      const prefs = await services.getPreferences(actorId);
      if (current() && prefs.readReceipts !== false)
        void channel.current?.send({
          type: 'broadcast',
          event: 'read_receipt',
          payload: { readerId: actorId, conversationId: id, readThrough: result.readThrough },
        });
      if (current()) onRead();
    } catch (failure) {
      if (current()) setError(dockFailureText(failure));
    } finally {
      reading.current = false;
      const latest = visibleMessageBoundary(scroll.current);
      if ((confirmed || refused) && current() && latest && latest.last !== readThrough.current)
        queueMicrotask(markVisible);
    }
  };
  useEffect(() => {
    const frame = requestAnimationFrame(() => void markVisible());
    return () => cancelAnimationFrame(frame);
  }, [messages, engaged, markVisible]);

  const attempt = async (operation, capturedDraft) => {
    // The send clears the draft it was written from: the draft's revision goes
    // with this attempt, the server answers with the new one and no separate
    // save follows. A server that answers with none (an older one, a replayed
    // send, a draft changed elsewhere) gets the old clearing save, once.
    const ticket =
      capturedDraft && !operation.inFlight && !operation.receipt
        ? continuityOwner.beginSend(continuity, id, capturedDraft)
        : null;
    try {
      await performMessengerSend(operation, {
        storage: window.localStorage,
        currentActor: () => identity.current,
        draftRevision: ticket?.revision,
        send: (body) =>
          services.request('/api/messenger/send-message', {
            method: 'POST',
            body,
            actorId,
            currentActor: () => identity.current,
          }),
        changed: (changed) => {
          if (!current()) return;
          setMessages((previous) =>
            reconcileMessengerMessage(
              previous,
              changed.receipt || messengerOperationMessage(changed)
            )
          );
        },
      });
      continuityOwner.endSend(continuity, id, ticket, capturedDraft, {
        sent: Boolean(operation.receipt),
        clearedRevision: ticket ? takeClearedDraftRevision(operation) : null,
      });
      if (current() && operation.receipt) {
        nearBottom.current = true;
        void load();
      }
    } catch (failure) {
      continuityOwner.endSend(continuity, id, ticket, capturedDraft, { sent: false });
      if (current()) setError(dockFailureText(failure));
    }
  };
  // A refused message has no Retry, so without this it would sit in the chat and
  // block the same words for good, even after the reason was put right.
  const removeRefused = (requestId) => {
    const operation = ops.current.get(requestId);
    if (!operation?.refusal || operation.receipt || operation.inFlight) return;
    try {
      forgetMessengerSendOperation(window.localStorage, operation);
    } catch {
      setSendProblem('This message could not be removed. Try again.');
      return;
    }
    ops.current.delete(requestId);
    setSendProblem('');
    setMessages((previous) => previous.filter((message) => message.id !== `temp-${requestId}`));
  };
  const send = (content = draft.text, consume = true, metadata = null) => {
    if (!current() || !content.trim() || content.length > 2000) return;
    const captured = continuity.state(id).draft;
    const quoted =
      consume && captured.replyToId
        ? messages.find((message) => message.id === captured.replyToId)
        : null;
    const wireContent = quoted
      ? `[REPLY:${formatReplyQuote(quoted.content || '', 80)}] ${content}`
      : content;
    if (wireContent.length > 2000) {
      setError('Reply Is Too Long. Shorten The Message');
      return;
    }
    // Repeated Enter/clicks while a send is ambiguous retain its request ID.
    const pending = [...ops.current.values()].find(
      (operation) => !operation.receipt && JSON.parse(operation.body).content === wireContent
    );
    if (pending?.refusal) {
      setSendProblem(messengerOperationMessage(pending).sendProblem);
      return;
    }
    setSendProblem('');
    if (pending) {
      void attempt(pending, consume ? captured : null);
      return;
    }
    const operation = createMessengerSendOperation({
      actorId,
      conversationId: id,
      content: wireContent,
      metadata,
    });
    ops.current.set(operation.requestId, operation);
    void attempt(operation, consume ? captured : null);
  };
  const clearPendingMedia = () => {
    if (pendingPreviewUrl.current) {
      URL.revokeObjectURL(pendingPreviewUrl.current);
      pendingPreviewUrl.current = null;
    }
    setPendingMedia(null);
  };
  const stageMedia = (media) => {
    if (!media || !current()) return;
    const resolved = resolveUploadMedia(media);
    if (!resolved || media.size > (resolved.kind === 'video' ? 50 : 10) * 1024 * 1024) {
      setError('Choose An Image Under 10MB Or Video Under 50MB');
      return;
    }
    if (pendingPreviewUrl.current) {
      URL.revokeObjectURL(pendingPreviewUrl.current);
      pendingPreviewUrl.current = null;
    }
    const previewUrl = URL.createObjectURL(media);
    pendingPreviewUrl.current = previewUrl;
    setError('');
    setPendingMedia({
      file: media,
      kind: resolved.kind,
      mimeType: resolved.mimeType,
      name: media.name || (resolved.kind === 'video' ? 'Video' : 'Photo'),
      previewUrl,
    });
    composer.current?.focus();
  };
  const sendPendingMedia = async () => {
    if (!pendingMedia || !current() || uploading) return;
    const mediaToSend = pendingMedia;
    const caption = draft.text.trim();
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    uploadAbort.current = controller;
    setError('');
    setUploading(true);
    setUploadProgress(0);
    try {
      const prepared = await prepareDockUploadFile(mediaToSend.file);
      if (!prepared || prepared.file.size > (prepared.kind === 'video' ? 50 : 10) * 1024 * 1024) {
        throw new Error('Choose An Image Under 10MB Or Video Under 50MB');
      }
      const response = await services.request(UPLOAD_ROUTE, {
        method: 'POST',
        body: JSON.stringify(
          attachmentUploadRequest({
            fileName: prepared.fileName,
            fileSize: prepared.file.size,
            mimeType: prepared.mimeType,
            conversationId: id,
          })
        ),
        actorId,
        currentActor: () => identity.current,
        signal: controller?.signal,
      });
      const grant = await readUploadGrant(response, id);
      if (!current()) return;
      await uploadDockFileWithProgress(prepared.file, grant.signedUrl, prepared.mimeType, {
        onProgress: (pct) => {
          if (current()) setUploadProgress(pct);
        },
        signal: controller?.signal,
        timeoutMs: prepared.kind === 'video' ? 600000 : 300000,
      });
      const encoded = encodeMessageMedia({
        kind: prepared.kind,
        url: grant.storedUrl,
        caption,
      });
      if (!encoded) throw new Error('Upload Produced An Unusable Address');
      const meta =
        prepared.width && prepared.height
          ? { media_width: prepared.width, media_height: prepared.height }
          : null;
      if (current()) {
        clearPendingMedia();
        send(encoded, Boolean(caption), meta);
      }
    } catch (failure) {
      if (current() && failure?.name !== 'AbortError') setError(dockFailureText(failure));
    } finally {
      if (uploadAbort.current === controller) uploadAbort.current = null;
      if (current()) {
        setUploading(false);
        setUploadProgress(null);
      }
    }
  };
  const upload = (event) => {
    const media = event.target.files?.[0];
    event.target.value = '';
    stageMedia(media);
  };
  const handlePaste = (event) => {
    if (uploading) return;
    const items = Array.from(event.clipboardData?.items || []);
    for (const item of items) {
      if (item.kind === 'file') {
        const pasted = item.getAsFile?.();
        if (pasted && resolveUploadMedia(pasted)) {
          event.preventDefault();
          stageMedia(pasted);
          return;
        }
      }
    }
    const pasted = Array.from(event.clipboardData?.files || []).find((f) => resolveUploadMedia(f));
    if (pasted) {
      event.preventDefault();
      stageMedia(pasted);
    }
  };
  const handleSubmit = () => {
    if (pendingMedia) {
      void sendPendingMedia();
      return;
    }
    send();
  };
  const openFull = () => {
    onMinimize();
    services.openMessenger(id);
  };
  const mediaOwner = { services, actorId, identity };
  const name = dockName(conversation);
  const account = dockAccount(conversation, actorId, undefined, recordClub);
  const official = isOfficialMessengerAccount(conversation);
  const officialBroadcaster = isOfficialBroadcastAccount(conversation);
  useEffect(() => () => clearTimeout(batchCopyTimerRef.current), []);
  useEffect(() => {
    if (!officialBroadcaster || !messages.length) return undefined;
    const targets = [];
    const idsByKey = new Map();
    for (const msg of messages) {
      if (!msg || msg.is_deleted || msg.media_metadata?.resolved === true) continue;
      const parsed = parseOfficialBugReport(msg);
      if (!parsed?.sourceTable || !parsed?.sourceId) continue;
      const key = `${parsed.sourceTable}:${parsed.sourceId}`;
      if (syncedTicketKeysRef.current.has(key)) continue;
      syncedTicketKeysRef.current.add(key);
      targets.push({ sourceTable: parsed.sourceTable, sourceId: parsed.sourceId });
      const list = idsByKey.get(key) || [];
      list.push(msg.id);
      idsByKey.set(key, list);
    }
    if (!targets.length) return undefined;
    let alive = true;
    void (async () => {
      try {
        const resp = await services.request('/api/messenger/bug-reports', {
          method: 'POST',
          body: JSON.stringify({ action: 'ticket_statuses', targets }),
          actorId,
          currentActor: () => identity.current,
        });
        const data = await resp.json().catch(() => null);
        if (!alive || !current() || !resp.ok || !data?.statuses) return;
        const resolvedUpdates = {};
        for (const [key, info] of Object.entries(data.statuses)) {
          if (info?.resolved) {
            for (const msgId of idsByKey.get(key) || []) resolvedUpdates[msgId] = 'resolved';
          }
        }
        if (Object.keys(resolvedUpdates).length > 0) {
          setOfficialStatusById((prev) => ({ ...prev, ...resolvedUpdates }));
        }
      } catch {
        /* best-effort background /admin status sync */
      }
    })();
    return () => {
      alive = false;
    };
  }, [officialBroadcaster, messages, actorId, services]);

  const handleDockTriageIncident = async ({ messageId, incidentId, triageState }) => {
    try {
      const resp = await services.request('/api/messenger/bug-reports', {
        method: 'POST',
        body: JSON.stringify({ action: 'triage_incident', incidentId, triageState, messageId }),
        actorId,
        currentActor: () => identity.current,
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok || data?.success !== true)
        throw new Error(data?.error || 'Could Not Update Incident');
      const now = data.triaged?.triagedAt || new Date().toISOString();
      publishReliabilityIncidentTriage(incidentId, triageState, now);
      setOfficialStatusById((prev) => ({ ...prev, [messageId]: triageState }));
      setMessages((prev) =>
        prev.map((m) =>
          m.id === messageId || m.media_metadata?.incident_id === incidentId
            ? {
                ...m,
                media_metadata: {
                  ...(m.media_metadata || {}),
                  owner_triage_status: triageState,
                  owner_triaged_at: now,
                  ...(triageState === 'resolved'
                    ? { resolved: true, resolved_at: now }
                    : { resolved: false }),
                },
              }
            : m
        )
      );
      services.broadcastSync('smarter_poker_unread_sync', 'refresh_unread');
      return true;
    } catch (failure) {
      if (current()) setError(dockFailureText(failure));
      return false;
    }
  };

  const handleDockResolveBug = async ({
    messageId,
    sourceTable,
    sourceId,
    notifyReporter = false,
  }) => {
    try {
      const resp = await services.request('/api/messenger/bug-reports', {
        method: 'POST',
        body: JSON.stringify({ action: 'resolve', sourceTable, sourceId, notifyReporter }),
        actorId,
        currentActor: () => identity.current,
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok || data?.success !== true)
        throw new Error(data?.error || 'Could Not Resolve Ticket');
      const now = new Date().toISOString();
      setOfficialStatusById((prev) => ({ ...prev, [messageId]: 'resolved' }));
      setMessages((prev) =>
        prev.map((m) =>
          m.id === messageId
            ? {
                ...m,
                media_metadata: { ...(m.media_metadata || {}), resolved: true, resolved_at: now },
              }
            : m
        )
      );
      services.broadcastSync('smarter_poker_unread_sync', 'refresh_unread');
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('sp:messenger-read-updated', { detail: { conversationId: id } })
        );
      }
      return true;
    } catch (failure) {
      if (current()) setError(dockFailureText(failure));
      return false;
    }
  };

  const handleDockClearResolved = async (resolvedIds) => {
    if (clearingResolved || !resolvedIds.length) return;
    setClearingResolved(true);
    try {
      const resp = await services.request('/api/messenger/delete-message', {
        method: 'POST',
        body: JSON.stringify({ messageIds: resolvedIds, deleteType: 'for_me' }),
        actorId,
        currentActor: () => identity.current,
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok || data?.success !== true)
        throw new Error(data?.error || 'Could Not Clear Resolved Alerts');
      const hidden = new Set(
        Array.isArray(data.hiddenIds) && data.hiddenIds.length ? data.hiddenIds : resolvedIds
      );
      if (current()) {
        setMessages((prev) => prev.filter((m) => !hidden.has(m.id)));
        services.broadcastSync('smarter_poker_unread_sync', 'refresh_unread');
        onRead();
      }
    } catch (failure) {
      if (current()) setError(dockFailureText(failure));
    } finally {
      if (current()) setClearingResolved(false);
    }
  };

  const isDockMsgResolved = (msg) =>
    Boolean(
      officialStatusById[msg.id] === 'resolved' ||
      msg.media_metadata?.resolved === true ||
      msg.media_metadata?.owner_triage_status === 'resolved'
    );
  const resolvedDockIds = officialBroadcaster
    ? messages
        .filter((m) => !m.is_deleted && isMessageId(m.id) && isDockMsgResolved(m))
        .map((m) => m.id)
    : [];
  const openDockMessages = officialBroadcaster
    ? messages.filter((m) => !m.is_deleted && !isDockMsgResolved(m))
    : [];
  const filteredDockMessages =
    !officialBroadcaster || officialFilter === 'all'
      ? messages
      : messages.filter((m) => {
          if (officialFilter === 'open') return !isDockMsgResolved(m);
          if (officialFilter === 'bug') {
            const kind = classifyOfficialThreadMessage(m);
            return kind === 'bug_report' || kind === 'help_ticket';
          }
          return classifyOfficialThreadMessage(m) === officialFilter;
        });
  const dockStormGroups = officialBroadcaster
    ? groupOfficialAlertStorms(filteredDockMessages)
    : filteredDockMessages.map((m) => ({ latest: m, earlier: [], incidentId: null }));
  const openSupport = () => {
    const supportPath = `/hub/messenger?compose=true&uid=${SMARTER_POKER_SUPPORT_ID}`;
    if (typeof services.openHubPath === 'function') services.openHubPath(supportPath);
    else services.openMessenger();
  };
  return (
    <div
      className={`dock-chat ${dragOver ? 'dock-chat-dragover' : ''}`}
      data-dock-conversation={id}
      onFocusCapture={() => setEngaged(true)}
      onPointerDown={() => setEngaged(true)}
      onDragOver={(event) => {
        if (officialBroadcaster) return;
        if (Array.from(event.dataTransfer?.types || []).includes('Files')) {
          event.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setDragOver(false);
      }}
      onDrop={(event) => {
        if (officialBroadcaster) return;
        event.preventDefault();
        setDragOver(false);
        const dropped = Array.from(event.dataTransfer?.files || []).find((f) =>
          resolveUploadMedia(f)
        );
        if (dropped) stageMedia(dropped);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onMinimize();
        }
      }}
    >
      <header className="dock-chat-header">
        <img
          className="dock-chat-avatar"
          src={(() => {
            const raw =
              typeof conversation.otherUser?.avatar_url === 'string'
                ? conversation.otherUser.avatar_url.trim()
                : '';
            if (!raw) return 'https://smarter.poker/avatars/table/free_ninja@2x.webp';
            if (/^data:image\/svg\+xml\b/i.test(raw)) {
              let decoded = raw;
              try {
                decoded = decodeURIComponent(raw);
              } catch {
                /* keep raw */
              }
              if (
                (/<linearGradient\b/i.test(decoded) && /letter-spacing=["']1["']/i.test(decoded)) ||
                /<text\b[^>]*>\s*[A-Za-z0-9?]{0,3}\s*<\/text>/i.test(decoded)
              ) {
                return 'https://smarter.poker/avatars/table/free_ninja@2x.webp';
              }
            }
            return raw.startsWith('/avatars/') ? `https://smarter.poker${raw}` : raw;
          })()}
          alt=""
        />
        <div className="dock-chat-person">
          <button
            type="button"
            className="dock-open-chat"
            title={dockAccountLabel(conversation, actorId)}
            aria-label={`Open Conversation With ${account.name}`}
            onClick={openFull}
          />
          <strong data-user-content>
            {account.alias ? (
              account.name
            ) : (
              <PokerAlias conversation={conversation} account={account} />
            )}
          </strong>
          <small data-user-content>
            {account.alias ? (
              <PokerAlias conversation={conversation} account={account} />
            ) : (
              <span key={typing ? 'typing' : 'idle'}>{typing ? 'Typing...' : 'Messenger'}</span>
            )}
          </small>
        </div>
        <button
          type="button"
          aria-label="Expand Conversation"
          title="Open In Messenger"
          onClick={openFull}
        >
          <Maximize2 size={17} />
        </button>
        <button type="button" aria-label="Minimize Conversation" onClick={onMinimize}>
          <Minus size={20} />
        </button>
        <button type="button" aria-label="Close Conversation" onClick={onClose}>
          <X size={20} />
        </button>
      </header>
      <MessengerChips
        db={services.supabase}
        viewer={actorId}
        conversation={conversation}
        onClub={setRecordClub}
      />
      {!official && conversation.relationshipTags?.length > 0 && (
        <div className="dock-chat-relationships" aria-label="Club Relationships">
          {conversation.relationshipTags.map((tag) => (
            <p key={tag.clubId}>{tag.label}</p>
          ))}
        </div>
      )}
      {error && (
        <div className="dock-chat-error" role="alert">
          {error}{' '}
          <button
            type="button"
            onClick={() => {
              void load();
              void markVisible();
            }}
          >
            Retry
          </button>
        </div>
      )}
      {sendProblem && (
        <div className="dock-chat-error" role="alert">
          {sendProblem}
          <button type="button" onClick={() => setSendProblem('')}>
            Dismiss
          </button>
        </div>
      )}
      {draft.conflict && (
        <div className="dock-chat-error" role="alert">
          Draft Changed In Another Window{' '}
          <button type="button" onClick={() => continuity.resolve(id, 'draft', true)}>
            Keep This Draft
          </button>{' '}
          <button type="button" onClick={() => continuity.resolve(id, 'draft', false)}>
            Use Synced Draft
          </button>
        </div>
      )}
      {continuityOwner.needsAttention(continuity, id) && (
        <div className="dock-chat-error" role="status">
          Conversation Sync Needs Attention{' '}
          <button
            type="button"
            onClick={() => {
              void continuity.read(id);
              void continuity.write(id, 'draft');
              void continuity.write(id, 'position');
            }}
          >
            Retry
          </button>
        </div>
      )}
      {officialBroadcaster && messages.length > 0 && (
        <div className="dock-official-triage" data-testid="dock-official-triage-bar">
          {[
            ['all', 'All'],
            ['open', 'Open'],
            ['incident', 'Incidents'],
            ['bug', 'Bugs'],
          ].map(([filterKey, filterLabel]) => (
            <button
              key={filterKey}
              type="button"
              aria-pressed={officialFilter === filterKey}
              className={`dock-official-chip ${officialFilter === filterKey ? 'dock-official-chip-active' : ''}`}
              onClick={() => setOfficialFilter(filterKey)}
            >
              {filterLabel}
            </button>
          ))}
          {openDockMessages.length > 0 && (
            <button
              type="button"
              className="dock-official-chip"
              onClick={async () => {
                const brief = formatBatchOfficialHandoff(
                  openDockMessages,
                  incidentResultsRef.current
                );
                if (brief && (await copyDockText(brief))) {
                  setBatchCopied(true);
                  clearTimeout(batchCopyTimerRef.current);
                  batchCopyTimerRef.current = setTimeout(() => setBatchCopied(false), 3000);
                }
              }}
            >
              {batchCopied ? 'Copied All' : `Copy Open (${openDockMessages.length})`}
            </button>
          )}
          {resolvedDockIds.length > 0 && (
            <button
              type="button"
              className="dock-official-chip dock-official-chip-danger"
              disabled={clearingResolved}
              onClick={() => void handleDockClearResolved(resolvedDockIds)}
            >
              {clearingResolved ? 'Clearing...' : `Clear (${resolvedDockIds.length})`}
            </button>
          )}
        </div>
      )}
      <div
        className="dock-chat-messages"
        ref={scroll}
        role="log"
        aria-label={`Messages With ${name}`}
        aria-live="polite"
        onScroll={() => {
          if (scroll.current)
            nearBottom.current =
              scroll.current.scrollHeight - scroll.current.clientHeight - scroll.current.scrollTop <
              64;
          if (engaged) {
            const boundary = visibleMessageBoundary(scroll.current);
            // Remembered on the device now; saved to the account on leaving.
            if (boundary)
              continuityOwner.edit(continuity, id, 'position', {
                messageId: boundary.first,
                offset: boundary.offset,
              });
          }
          void markVisible();
        }}
      >
        {loading && <p role="status">Loading Messages...</p>}
        {older && (
          <button
            className="dock-history"
            type="button"
            onClick={() => void load(messages.find((message) => isMessageId(message.id)))}
          >
            Load Earlier Messages
          </button>
        )}
        {!loading && !messages.length && !error && (
          <p className="dock-empty">Start A Conversation With {name}</p>
        )}
        {!loading && messages.length > 0 && dockStormGroups.length === 0 && (
          <p className="dock-empty">No Matching Alerts In This Filter</p>
        )}
        {dockStormGroups.map((group) => {
          const message = group.latest;
          const own = message.sender_id === actorId;
          const { replyQuote, body } = extractReplyPrefix(message.content || '');
          const media =
            !message.is_deleted && message.message_type !== 'invoice' && safeMedia(message.content);
          const visualMedia = Boolean(media && isVisualMediaKind(media.kind));
          const payableInvoice =
            !message.is_deleted &&
            message.message_type === 'invoice' &&
            isPayableInvoiceMessage(message.media_metadata);
          const structuredOfficial =
            !message.is_deleted &&
            Boolean(reliabilityIncidentControls(message) || officialBugReportControls(message));
          return (
            <div
              key={message.id}
              data-message-id={message.id}
              className={`dock-message ${own ? 'dock-own' : ''} ${officialBroadcaster || structuredOfficial ? 'dock-official-message' : ''}`}
            >
              <div
                className={`dock-message-bubble ${visualMedia || isVipOfferMessage(message) ? 'dock-media-bubble' : ''} ${payableInvoice ? 'dock-invoice-bubble' : ''} ${structuredOfficial ? 'dock-official-bubble' : ''}`}
                data-media-frame={visualMedia ? media.kind : undefined}
                title={new Date(message.created_at).toLocaleString()}
              >
                {message.is_deleted ? (
                  <em>Message Removed</em>
                ) : payableInvoice ? (
                  <DockInvoiceCard
                    conversationId={message.conversation_id || id}
                    meta={message.media_metadata}
                    services={services}
                    actorId={actorId}
                    identity={identity}
                    onOpenFull={openFull}
                  />
                ) : message.message_type === 'invoice' ? (
                  <button type="button" onClick={openFull}>
                    Open Invoice In Messenger
                  </button>
                ) : visualMedia ? (
                  <DockMedia
                    media={media}
                    owner={mediaOwner}
                    dimensions={extractMediaDimensions(message.media_metadata || message.metadata)}
                    replyQuote={replyQuote}
                  />
                ) : media?.kind === 'audio' ? (
                  <>
                    {replyQuote && <div className="dock-reply-quote">{replyQuote}</div>}
                    <DockAudio url={media.url} owner={mediaOwner} />
                  </>
                ) : isVipOfferMessage(message) ? (
                  <VipOfferCard message={message} />
                ) : structuredOfficial ? (
                  <DockOfficialCard
                    message={message}
                    actorId={actorId}
                    conversationId={id}
                    mediaOwner={mediaOwner}
                    supabaseClient={services.supabase}
                    onOpenPath={services.openHubPath}
                    occurrenceCount={1 + group.earlier.length}
                    earlierOccurrences={group.earlier}
                    statusOverride={officialStatusById[message.id] || null}
                    onTriageIncident={officialBroadcaster ? handleDockTriageIncident : null}
                    onResolveBug={officialBroadcaster ? handleDockResolveBug : null}
                    onIncidentStatusLoaded={(msgId, stateValue, res) => {
                      if (res?.incident?.id) incidentResultsRef.current[res.incident.id] = res;
                      if (stateValue) {
                        setOfficialStatusById((prev) =>
                          prev[msgId] === stateValue ? prev : { ...prev, [msgId]: stateValue }
                        );
                      }
                    }}
                  />
                ) : (
                  <>
                    {replyQuote && <div className="dock-reply-quote">{replyQuote}</div>}
                    {renderDockBodyWithLinks(body)}
                  </>
                )}
              </div>
              {own && (
                <small className="dock-message-status">
                  {message.status === 'sending' ? (
                    'Sending...'
                  ) : message.status === 'failed' && message.sendProblem ? (
                    <>
                      <span role="alert">{message.sendProblem}</span>{' '}
                      <button type="button" onClick={() => removeRefused(message.request_id)}>
                        Remove
                      </button>
                    </>
                  ) : message.status === 'failed' ? (
                    <button
                      type="button"
                      onClick={() => {
                        const operation = ops.current.get(message.request_id);
                        if (operation) void attempt(operation);
                      }}
                    >
                      Not Sent. Retry
                    </button>
                  ) : message.is_read || message.status === 'read' ? (
                    'Seen'
                  ) : (
                    'Sent'
                  )}
                </small>
              )}
              {!officialBroadcaster && !message.is_deleted && isMessageId(message.id) && (
                <button
                  type="button"
                  className="dock-reply"
                  aria-label="Reply To Message"
                  onClick={() => {
                    continuityOwner.edit(continuity, id, 'draft', {
                      text: draft.text,
                      replyToId: message.id,
                    });
                    composer.current?.focus();
                  }}
                >
                  <Reply size={14} />
                </button>
              )}
            </div>
          );
        })}
        {typing && (
          <div className="dock-typing" role="status">
            {name} Is Typing...
          </div>
        )}
      </div>
      {newAvailable && (
        <button
          type="button"
          className="dock-new-messages"
          onClick={() => {
            setNewAvailable(false);
            nearBottom.current = true;
            void load();
          }}
        >
          {officialBroadcaster ? 'New Alert Below' : 'New Messages'}
        </button>
      )}
      {officialBroadcaster ? (
        <div className="dock-official-readonly" data-testid="dock-official-readonly">
          <span>Automated System Alerts</span>
          <button type="button" onClick={openSupport}>
            Message Support
          </button>
        </div>
      ) : (
        <>
          {draft.replyToId && (
            <div className="dock-reply-banner">
              Replying To Message{' '}
              <button
                type="button"
                aria-label="Cancel Reply"
                onClick={() => {
                  continuity.edit(id, 'draft', { text: draft.text, replyToId: null });
                  void continuity.write(id, 'draft');
                }}
              >
                <X size={14} />
              </button>
            </div>
          )}
          {emojis && (
            <div className="dock-emojis">
              {[
                '\u{1f600}',
                '\u{1f602}',
                '\u{2764}\u{fe0f}',
                '\u{1f44d}',
                '\u{1f389}',
                '\u{1f60e}',
              ].map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  aria-label={`Insert ${emoji}`}
                  onClick={() => {
                    editDraft((draft.text + emoji).slice(0, 2000));
                    setEmojis(false);
                    composer.current?.focus();
                  }}
                >
                  {emoji}
                </button>
              ))}
            </div>
          )}
          {uploading && (
            <div className="dock-upload-progress" role="status">
              <span>
                {uploadProgress != null ? `Uploading ${uploadProgress}%` : 'Uploading...'}
              </span>
              <div className="dock-upload-bar">
                <div style={{ width: `${Math.max(5, uploadProgress ?? 15)}%` }} />
              </div>
              <button
                type="button"
                aria-label="Cancel Upload"
                onClick={() => {
                  try {
                    uploadAbort.current?.abort();
                  } catch {
                    /* ignore */
                  }
                }}
              >
                Cancel
              </button>
            </div>
          )}
          {pendingMedia && !uploading && (
            <div className="dock-media-preview" data-attachment-preview>
              {pendingMedia.kind === 'video' ? (
                <video src={pendingMedia.previewUrl} muted playsInline preload="metadata" />
              ) : (
                <img src={pendingMedia.previewUrl} alt="Attachment Preview" />
              )}
              <span>
                <strong>{pendingMedia.kind === 'video' ? 'Video Ready' : 'Photo Ready'}</strong>
                <small>{pendingMedia.name}</small>
              </span>
              <button type="button" aria-label="Remove Attachment" onClick={clearPendingMedia}>
                <X size={14} />
              </button>
            </div>
          )}
          <form
            className="dock-composer"
            onSubmit={(event) => {
              event.preventDefault();
              handleSubmit();
            }}
          >
            <input ref={file} type="file" accept="image/*,video/*" hidden onChange={upload} />
            <button
              type="button"
              aria-label="Attach Photo Or Video"
              disabled={uploading}
              onClick={() => file.current?.click()}
            >
              <ImagePlus size={21} />
            </button>
            <textarea
              ref={composer}
              aria-label={`Message ${name}`}
              placeholder={uploading ? 'Uploading...' : pendingMedia ? 'Add A Caption...' : 'Aa'}
              rows={1}
              maxLength={2000}
              value={draft.text}
              onPaste={handlePaste}
              onChange={(event) => {
                editDraft(event.target.value);
                if (Date.now() - typingSent.current > 1500) {
                  typingSent.current = Date.now();
                  void channel.current?.send({
                    type: 'broadcast',
                    event: 'typing',
                    payload: { userId: actorId },
                  });
                }
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  handleSubmit();
                }
              }}
            />
            <button
              type="button"
              aria-label="Choose Emoji"
              aria-expanded={emojis}
              onClick={() => setEmojis((value) => !value)}
            >
              <Smile size={21} />
            </button>
            {draft.text.trim() || pendingMedia ? (
              <button
                type="submit"
                disabled={uploading}
                aria-label={pendingMedia ? 'Send Attachment' : 'Send Message'}
              >
                <Send size={21} />
              </button>
            ) : (
              <button type="button" aria-label="Send Like" onClick={() => send('\u{1f44d}', false)}>
                <ThumbsUp size={21} />
              </button>
            )}
          </form>
        </>
      )}
    </div>
  );
}
