/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  FEEDBACK FORM — User Voice
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Categorized support request submission to Supabase.
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useIsMounted } from '../../hooks/useIsMounted';
import { supabase } from '../../lib/supabase';
import { useAuthUser } from '../../hooks/useAuthUser';
import { useToast } from '../common/Toast';
import './FeedbackForm.css';
import { reportError } from '../../utils/errorReporter';
import {
  getRecentErrorBreadcrumbs,
  sanitizeDiagnosticBreadcrumbText,
} from '../../utils/diagnosticBreadcrumbs';
import { runningBuildId } from '../../lib/buildIdentity';
import { masterBus } from '../../core/MasterBus';

const FEEDBACK_QUEUE_PREFIX = 'ca_pending_feedback_v1:';
const MAX_QUEUED_FEEDBACK = 10;
const MAX_SCREENSHOT_FILE_BYTES = 15 * 1024 * 1024;
const MAX_INLINE_SCREENSHOT_CHARS = 380_000;
const SAFE_BUS_BREADCRUMB_TYPES = new Set([
  'SYSTEM_ERROR',
  'COMPONENT_CRASH',
  'HORSE_BUG_REPORT',
  'WS_CONNECTED',
  'WS_DISCONNECTED',
  'WS_RECONNECTING',
  'WS_CONNECTION_FAILED',
  'REALTIME_CONNECTED',
  'REALTIME_DISCONNECTED',
  'CONNECTION_RESTORED',
  'TABLE_SEATED',
  'TABLE_LEFT',
  'ACTION_REJECTED',
]);

let fallbackUuidSeq = 0;

export interface PendingFeedbackItem {
  id: string;
  userId: string;
  category: 'bug' | 'suggestion' | 'other';
  descriptionBase: string;
  diagnosticLines: string[];
  screenshotDataUrl: string | null;
  createdAt: string;
}

export function generateFeedbackSubmissionId(): string {
  const cryptoObj = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return cryptoObj.randomUUID();
  }
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    cryptoObj.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
  }
  fallbackUuidSeq = (fallbackUuidSeq + 1) & 0xffff;
  const tsHex = Date.now().toString(16).padStart(12, '0').slice(-12);
  const seqHex = fallbackUuidSeq.toString(16).padStart(4, '0');
  return `${tsHex.slice(0, 8)}-${tsHex.slice(8, 12)}-4000-8000-${seqHex.padStart(12, '0')}`;
}

export function isOfflineFeedbackError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator !== null && navigator.onLine === false) {
    return true;
  }
  if (!err) return false;
  const code =
    typeof err === 'object' && err !== null ? (err as { code?: unknown }).code : undefined;
  if (code !== undefined && code !== null && String(code) !== '' && String(code) !== '20') {
    return false;
  }
  const name =
    typeof err === 'object' && err !== null && typeof (err as { name?: unknown }).name === 'string'
      ? (err as { name: string }).name
      : '';
  if (name === 'AbortError' || name === 'TimeoutError') return true;
  const message =
    typeof err === 'string'
      ? err
      : typeof err === 'object' &&
          err !== null &&
          typeof (err as { message?: unknown }).message === 'string'
        ? (err as { message: string }).message
        : '';
  return /failed to fetch|load failed|networkerror|network request failed|network connection was lost|timed out/i.test(
    message
  );
}

function feedbackQueueKey(userId: string): string {
  return `${FEEDBACK_QUEUE_PREFIX}${userId}`;
}

export function readPendingFeedbackQueue(userId: string): PendingFeedbackItem[] {
  if (!userId || typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(feedbackQueueKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is PendingFeedbackItem =>
      Boolean(
        item &&
        typeof item.id === 'string' &&
        item.userId === userId &&
        typeof item.descriptionBase === 'string'
      )
    );
  } catch {
    return [];
  }
}

function writePendingFeedbackQueue(userId: string, items: PendingFeedbackItem[]): boolean {
  if (!userId || typeof window === 'undefined') return false;
  try {
    if (!items.length) {
      window.localStorage.removeItem(feedbackQueueKey(userId));
    } else {
      window.localStorage.setItem(
        feedbackQueueKey(userId),
        JSON.stringify(items.slice(-MAX_QUEUED_FEEDBACK))
      );
    }
    return true;
  } catch {
    return false;
  }
}

export function enqueuePendingFeedback(userId: string, item: PendingFeedbackItem): boolean {
  const current = readPendingFeedbackQueue(userId).filter((existing) => existing.id !== item.id);
  current.push(item);
  return writePendingFeedbackQueue(userId, current);
}

function dataUrlToBlob(dataUrl: string): Blob | null {
  try {
    const commaIdx = dataUrl.indexOf(',');
    if (commaIdx <= 0) return null;
    const header = dataUrl.slice(0, commaIdx);
    const mimeMatch = header.match(/data:([^;]+);base64/i);
    const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
    const binary = atob(dataUrl.slice(commaIdx + 1));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mime });
  } catch {
    return null;
  }
}

async function downscaleScreenshotFile(file: File): Promise<string> {
  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('Unable To Read Screenshot File'));
    reader.readAsDataURL(file);
  });
  if (!rawDataUrl) throw new Error('Unable To Read Screenshot File');

  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return rawDataUrl.slice(0, MAX_INLINE_SCREENSHOT_CHARS);
  }

  return new Promise<string>((resolve) => {
    const probeCanvas = document.createElement('canvas');
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = typeof probeCanvas.getContext === 'function' ? probeCanvas.getContext('2d') : null;
    } catch {
      ctx = null;
    }
    if (!ctx) {
      resolve(rawDataUrl.length <= MAX_INLINE_SCREENSHOT_CHARS ? rawDataUrl : rawDataUrl);
      return;
    }

    const img = new Image();
    img.onload = () => {
      try {
        const maxEdge = 1200;
        const width = img.naturalWidth || img.width || 1;
        const height = img.naturalHeight || img.height || 1;
        const scale = Math.min(1, maxEdge / Math.max(width, height));
        const targetW = Math.max(1, Math.round(width * scale));
        const targetH = Math.max(1, Math.round(height * scale));
        probeCanvas.width = targetW;
        probeCanvas.height = targetH;
        ctx!.drawImage(img, 0, 0, targetW, targetH);
        let compressed = probeCanvas.toDataURL('image/jpeg', 0.74);
        if (compressed.length > MAX_INLINE_SCREENSHOT_CHARS) {
          compressed = probeCanvas.toDataURL('image/jpeg', 0.56);
        }
        resolve(compressed || rawDataUrl);
      } catch {
        resolve(rawDataUrl);
      }
    };
    img.onerror = () => resolve(rawDataUrl);
    img.src = rawDataUrl;
  });
}

async function resolveFeedbackScreenshotUpload(
  client: typeof supabase,
  userId: string,
  submissionId: string,
  screenshotDataUrl: string | null
): Promise<{ screenshotColumnUrl: string | null; publicHttpUrl: string | null }> {
  if (!screenshotDataUrl) {
    return { screenshotColumnUrl: null, publicHttpUrl: null };
  }
  const typedClient = client as unknown as {
    storage?: {
      from: (bucket: string) => {
        upload: (
          path: string,
          body: Blob,
          opts: { contentType: string; upsert: boolean }
        ) => Promise<{ error?: unknown }>;
        getPublicUrl?: (path: string) => { data?: { publicUrl?: string } };
      };
    };
  };
  if (
    typeof typedClient?.storage?.from === 'function' &&
    !(typeof navigator !== 'undefined' && navigator.onLine === false)
  ) {
    const blob = dataUrlToBlob(screenshotDataUrl);
    if (blob) {
      const objectPath = `feedback/${userId}/${submissionId}.jpg`;
      try {
        const bucket = typedClient.storage.from('uploads');
        const { error: uploadErr } = await bucket.upload(objectPath, blob, {
          contentType: 'image/jpeg',
          upsert: false,
        });
        const duplicate =
          uploadErr &&
          /duplicate|already exists|409/i.test(
            String(
              (uploadErr as { message?: string; statusCode?: string }).message ||
                (uploadErr as { statusCode?: string }).statusCode ||
                ''
            )
          );
        if (!uploadErr || duplicate) {
          const publicUrl = bucket.getPublicUrl?.(objectPath)?.data?.publicUrl;
          if (typeof publicUrl === 'string' && /^https?:\/\//i.test(publicUrl)) {
            return { screenshotColumnUrl: publicUrl, publicHttpUrl: publicUrl };
          }
        }
      } catch {
        // Fall back to compact JPEG data URL in screenshot_url when storage upload is unavailable.
      }
    }
  }
  const fallbackColumn =
    screenshotDataUrl.length <= MAX_INLINE_SCREENSHOT_CHARS ? screenshotDataUrl : null;
  return { screenshotColumnUrl: fallbackColumn, publicHttpUrl: null };
}

function collectSanitizedBreadcrumbs(): string[] {
  const scrub =
    typeof sanitizeDiagnosticBreadcrumbText === 'function'
      ? sanitizeDiagnosticBreadcrumbText
      : (v: unknown) =>
          String(v ?? '')
            .replace(/[\r\n\t]+/g, ' ')
            .trim()
            .slice(0, 120);

  const busCrumbs: string[] = [];
  try {
    const getLog = (masterBus as unknown as { getEventLog?: () => Array<Record<string, any>> })
      ?.getEventLog;
    const entries = typeof getLog === 'function' ? getLog.call(masterBus) : [];
    if (Array.isArray(entries)) {
      for (let i = entries.length - 1; i >= 0 && busCrumbs.length < 2; i -= 1) {
        const entry = entries[i];
        if (!entry || !SAFE_BUS_BREADCRUMB_TYPES.has(String(entry.type || ''))) continue;
        const stamp = typeof entry.timestamp === 'string' ? entry.timestamp.slice(11, 19) : '';
        const payload = entry.payload && typeof entry.payload === 'object' ? entry.payload : {};
        const codePart = typeof payload.code === 'string' ? ` ${payload.code}` : '';
        const tablePart =
          typeof payload.tableId === 'string' ? ` table:${payload.tableId.slice(0, 8)}` : '';
        const msgPart =
          typeof payload.message === 'string' ? ` ${payload.message.slice(0, 64)}` : '';
        const summary = scrub(`${stamp} ${entry.type}${codePart}${tablePart}${msgPart}`);
        if (summary) busCrumbs.unshift(summary);
      }
    }
  } catch {
    // Optional bus telemetry never blocks feedback submission.
  }

  const errorCrumbs =
    typeof getRecentErrorBreadcrumbs === 'function' ? getRecentErrorBreadcrumbs(3) : [];
  return [...busCrumbs, ...errorCrumbs.map((c) => scrub(c)).filter(Boolean)].slice(-4);
}

async function submitFeedbackRecord(
  client: typeof supabase,
  item: PendingFeedbackItem
): Promise<void> {
  let screenshotColumnUrl: string | null = null;
  let publicHttpUrl: string | null = null;
  if (item.screenshotDataUrl) {
    ({ screenshotColumnUrl, publicHttpUrl } = await resolveFeedbackScreenshotUpload(
      client,
      item.userId,
      item.id,
      item.screenshotDataUrl
    ));
  }
  const lines = [
    ...item.diagnosticLines,
    publicHttpUrl ? `Screenshot: ${publicHttpUrl}` : '',
  ].filter(Boolean);
  const descriptionWithTelemetry = lines.length
    ? `${item.descriptionBase}\n\n${lines.join('\n')}`
    : item.descriptionBase;

  const { error: insertError } = await client.from('user_feedback').insert({
    id: item.id,
    user_id: item.userId,
    category: item.category,
    description: descriptionWithTelemetry,
    screenshot_url: screenshotColumnUrl,
    status: 'new',
    created_at: item.createdAt,
  });

  if (insertError) {
    const errCode = String((insertError as { code?: unknown }).code || '');
    if (errCode === '23505') return;
    throw insertError;
  }
}

export async function flushPendingFeedbackQueue(
  userId: string,
  client: typeof supabase = supabase
): Promise<number> {
  if (!userId) return 0;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 0;
  const pending = readPendingFeedbackQueue(userId);
  if (!pending.length) return 0;

  let sentCount = 0;
  const remaining: PendingFeedbackItem[] = [];
  for (let i = 0; i < pending.length; i += 1) {
    const item = pending[i];
    try {
      await submitFeedbackRecord(client, item);
      sentCount += 1;
    } catch (err) {
      if (isOfflineFeedbackError(err)) {
        remaining.push(...pending.slice(i));
        break;
      }
      // Permanent server/RLS rejection: drop malformed/rejected entry after reporting once so queue cannot wedge.
      reportError(err, 'FeedbackForm.Queued_feedback_flush_rejected');
    }
  }
  writePendingFeedbackQueue(userId, remaining);
  return sentCount;
}

export function FeedbackForm({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const { user } = useAuthUser();
  const toast = useToast();
  const [category, setCategory] = useState<'bug' | 'suggestion' | 'other'>('bug');
  const [description, setDescription] = useState('');
  const [screenshotDataUrl, setScreenshotDataUrl] = useState<string | null>(null);
  const [screenshotName, setScreenshotName] = useState<string>('');
  const [submitted, setSubmitted] = useState(false);
  const [queuedOffline, setQueuedOffline] = useState(false);
  const [pendingQueueCount, setPendingQueueCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mounted, setMounted] = useState(false);
  const isMounted = useIsMounted();
  const loadingRef = useRef(false);
  const flushingRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mountTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const toastRef = useRef(toast);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    toastRef.current = toast;
  }, [toast]);

  const syncPendingQueue = useCallback(async () => {
    if (!user?.id || flushingRef.current) return;
    flushingRef.current = true;
    try {
      const flushed = await flushPendingFeedbackQueue(user.id);
      if (!isMounted.current) return;
      setPendingQueueCount(readPendingFeedbackQueue(user.id).length);
      if (flushed > 0) {
        toastRef.current.success('Queued Support Request Sent');
      }
    } finally {
      flushingRef.current = false;
    }
  }, [isMounted, user?.id]);

  useEffect(() => {
    if (!user?.id || typeof window === 'undefined') return undefined;
    setPendingQueueCount(readPendingFeedbackQueue(user.id).length);
    void syncPendingQueue();
    const onOnline = () => {
      void syncPendingQueue();
    };
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('online', onOnline);
    };
  }, [syncPendingQueue, user?.id]);

  const requestClose = () => {
    if (loadingRef.current) return;
    onCloseRef.current();
  };

  useEffect(() => {
    if (isOpen) {
      previousFocusRef.current = document.activeElement as HTMLElement | null;
      setCategory('bug');
      setDescription('');
      setScreenshotDataUrl(null);
      setScreenshotName('');
      setSubmitted(false);
      setQueuedOffline(false);
      setLoading(false);
      loadingRef.current = false;
      setError(null);
      if (user?.id) {
        setPendingQueueCount(readPendingFeedbackQueue(user.id).length);
      }
      if (mountTimerRef.current) clearTimeout(mountTimerRef.current);
      mountTimerRef.current = setTimeout(() => {
        mountTimerRef.current = null;
        setMounted(true);
        closeButtonRef.current?.focus();
      }, 50);
    } else {
      if (mountTimerRef.current) {
        clearTimeout(mountTimerRef.current);
        mountTimerRef.current = null;
      }
      setMounted(false);
    }

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && isOpen && !loadingRef.current) onCloseRef.current();
    };
    document.addEventListener('keydown', handleEscape);

    return () => {
      document.removeEventListener('keydown', handleEscape);
      if (mountTimerRef.current) {
        clearTimeout(mountTimerRef.current);
        mountTimerRef.current = null;
      }
      previousFocusRef.current?.focus();
    };
  }, [isOpen, user?.id]);

  if (!isOpen) return null;

  const keepFocusInsideDialog = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab') return;
    const focusable = Array.from(
      dialogRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([tabindex="-1"]):not([type="file"]), a[href]'
      ) || []
    );
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const handleScreenshotSelect = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (event.target) event.target.value = '';
    if (!file) return;
    setError(null);
    if (file.type === 'image/svg+xml' || !/^image\/(png|jpeg|jpg|webp)$/i.test(file.type)) {
      setError('Please Select A PNG, JPEG, Or WebP Screenshot.');
      return;
    }
    if (file.size > MAX_SCREENSHOT_FILE_BYTES) {
      setError('Screenshot Must Be Under 15 MB.');
      return;
    }
    try {
      const prepared = await downscaleScreenshotFile(file);
      if (!isMounted.current) return;
      setScreenshotDataUrl(prepared);
      setScreenshotName(file.name || 'Screenshot.jpg');
    } catch (readErr) {
      reportError(readErr, 'FeedbackForm.Screenshot_prepare_failed');
      if (isMounted.current) {
        setError('Could Not Prepare Screenshot. Try Another Image.');
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loadingRef.current || !description.trim()) return;
    loadingRef.current = true;
    setLoading(true);
    setError(null);

    let pendingItem: PendingFeedbackItem | null = null;

    try {
      if (!user?.id) {
        throw new Error('An authenticated account is required to send a support request.');
      }

      const routeContext =
        typeof window !== 'undefined'
          ? `${window.location.pathname || '/'}${window.location.search || ''}`
          : '';
      const viewportContext =
        typeof window !== 'undefined'
          ? `${window.innerWidth}x${window.innerHeight} @${window.devicePixelRatio || 1}x`
          : '';
      const buildContext = runningBuildId();
      const breadcrumbs = collectSanitizedBreadcrumbs();
      const diagnosticLines = [
        routeContext ? `Route: ${routeContext}` : '',
        buildContext ? `Build: ${buildContext}` : '',
        viewportContext ? `Viewport: ${viewportContext}` : '',
        breadcrumbs.length ? `Breadcrumbs: ${breadcrumbs.join(' | ')}` : '',
      ].filter(Boolean);

      pendingItem = {
        id: generateFeedbackSubmissionId(),
        userId: user.id,
        category,
        descriptionBase: description.trim(),
        diagnosticLines,
        screenshotDataUrl,
        createdAt: new Date().toISOString(),
      };

      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new TypeError('Failed to fetch');
      }

      await submitFeedbackRecord(supabase, pendingItem);
      if (!isMounted.current) return;

      setQueuedOffline(false);
      setSubmitted(true);
      toast.success('Support Request Sent');
      void syncPendingQueue();
    } catch (submitError) {
      if (
        pendingItem &&
        user?.id &&
        isOfflineFeedbackError(submitError) &&
        enqueuePendingFeedback(user.id, pendingItem)
      ) {
        if (!isMounted.current) return;
        setPendingQueueCount(readPendingFeedbackQueue(user.id).length);
        setQueuedOffline(true);
        setSubmitted(true);
        toast.success('Support Request Saved Offline');
        return;
      }
      reportError(submitError, 'FeedbackForm.Feedback_submission_failed');
      if (!isMounted.current) return;
      setError('Support Request Could Not Be Sent. Try Again Or Email Support@Smarter.Poker.');
      toast.error('Support Request Not Sent');
    } finally {
      loadingRef.current = false;
      if (isMounted.current) setLoading(false);
    }
  };

  if (submitted) {
    return (
      <div className="feedback-overlay" onMouseDown={onClose}>
        <div
          ref={dialogRef}
          className="feedback-modal success"
          role="dialog"
          aria-modal="true"
          aria-labelledby="feedback-success-title"
          onMouseDown={(event) => event.stopPropagation()}
          onKeyDown={keepFocusInsideDialog}
          style={{
            opacity: mounted ? 1 : 0,
            transform: mounted ? 'translateY(0)' : 'translateY(8px)',
            transition: 'all 0.4s cubic-bezier(0.175, 0.885, 0.32, 1.275)',
          }}
        >
          <div className="success-icon" aria-hidden="true" />
          <h3 id="feedback-success-title">
            {queuedOffline ? 'Support Request Saved Offline' : 'Support Request Sent'}
          </h3>
          <p>
            {queuedOffline
              ? 'Your Request Will Send Automatically When Connection Returns.'
              : 'Your Request Is In The Support Queue.'}
          </p>
          <button ref={closeButtonRef} onClick={onClose} className="close-btn">
            Close
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="feedback-overlay" onMouseDown={requestClose}>
      <div
        ref={dialogRef}
        className="feedback-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="feedback-dialog-title"
        aria-describedby="feedback-dialog-description"
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={keepFocusInsideDialog}
      >
        <div className="feedback-header">
          <div>
            <span>Direct Support Circuit</span>
            <h2 id="feedback-dialog-title">Send Support Request</h2>
          </div>
          <button
            ref={closeButtonRef}
            onClick={requestClose}
            disabled={loading}
            aria-label="Close Support Request"
          >
            ×
          </button>
        </div>

        <form onSubmit={handleSubmit} className="feedback-form">
          <p id="feedback-dialog-description">
            Send A Bug Report, Product Suggestion, Or Account Question To The Live Support Queue.
          </p>

          {pendingQueueCount > 0 && (
            <div className="feedback-offline-banner" role="status">
              <span>
                {pendingQueueCount === 1
                  ? '1 Queued Request Waiting For Connection'
                  : `${pendingQueueCount} Queued Requests Waiting For Connection`}
              </span>
              <button
                type="button"
                className="feedback-retry-queue-btn"
                onClick={() => void syncPendingQueue()}
                disabled={loading}
              >
                Retry Now
              </button>
            </div>
          )}

          <fieldset>
            <legend>Category</legend>
            <div className="category-select">
              {(['bug', 'suggestion', 'other'] as const).map((cat) => (
                <button
                  key={cat}
                  type="button"
                  className={category === cat ? 'active' : ''}
                  aria-pressed={category === cat}
                  onClick={() => setCategory(cat)}
                >
                  {cat.charAt(0).toUpperCase() + cat.slice(1)}
                </button>
              ))}
            </div>
          </fieldset>

          <label htmlFor="support-request-description">Description</label>
          <textarea
            id="support-request-description"
            required
            rows={5}
            placeholder="Tell Us What Happened Or What You'd Like To See..."
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />

          <div className="feedback-screenshot-row">
            <input
              ref={fileInputRef}
              id="support-request-screenshot"
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="feedback-screenshot-input"
              tabIndex={-1}
              onChange={handleScreenshotSelect}
              disabled={loading}
            />
            {!screenshotDataUrl ? (
              <button
                type="button"
                className="feedback-screenshot-btn"
                onClick={() => fileInputRef.current?.click()}
                disabled={loading}
              >
                Attach Screenshot (Optional)
              </button>
            ) : (
              <div
                className="feedback-screenshot-preview"
                data-testid="feedback-screenshot-preview"
              >
                <img src={screenshotDataUrl} alt="Attached Screenshot Preview" />
                <div className="feedback-screenshot-meta">
                  <span>{screenshotName || 'Attached Screenshot'}</span>
                  <button
                    type="button"
                    className="feedback-screenshot-remove"
                    onClick={() => {
                      setScreenshotDataUrl(null);
                      setScreenshotName('');
                    }}
                    disabled={loading}
                  >
                    Remove Screenshot
                  </button>
                </div>
              </div>
            )}
          </div>

          {error && (
            <div className="error-text" role="alert">
              {error}
            </div>
          )}

          <div className="form-footer">
            <button type="button" className="cancel" onClick={requestClose} disabled={loading}>
              Cancel
            </button>
            <button type="submit" className="submit" disabled={!description.trim() || loading}>
              {loading ? 'Sending Request...' : 'Send Support Request'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default FeedbackForm;
