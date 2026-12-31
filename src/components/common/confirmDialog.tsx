/* eslint-disable react-refresh/only-export-components */
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  confirmDialog — Promise-based imperative confirmation
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Premium, themed replacement for the blocking native `window.confirm()`.
 * A single <ConfirmHost/> is mounted once at the app root (next to the toast
 * bridge). Any code — inside or outside React — can then call:
 *
 *     if (await confirmDialog({ message: 'Delete this?', variant: 'danger' })) { ... }
 *
 * The call resolves `true` when the user confirms and `false` on cancel/escape/
 * backdrop. Concurrent calls are queued so two confirms never stomp each other.
 *
 * Why imperative (vs. per-component modal state): it makes each call site a
 * one-line swap from `confirm(...)`, with no extra state/JSX bolted onto the
 * (often very large) page components.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { ConfirmModal } from './ConfirmModal';

export interface ConfirmOptions {
  title?: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  variant?: 'default' | 'danger';
  /** Optional countdown in seconds before the Confirm button unlocks. */
  cooldownSeconds?: number;
  /** Optional third action button label (used by confirmDialogChoice). */
  extraActionLabel?: string;
}

export type ConfirmChoice = 'confirm' | 'extra' | 'cancel';

interface ConfirmRequest {
  id: number;
  opts: ConfirmOptions;
  resolve: (value: ConfirmChoice) => void;
}

// Module-level bridge between the imperative API and the mounted host.
let enqueue: ((req: ConfirmRequest) => void) | null = null;
let counter = 0;

/** Returns true when <ConfirmHost /> is mounted at the app root. */
export function isConfirmHostMounted(): boolean {
  return enqueue !== null;
}

/**
 * Show a themed confirmation dialog with an optional third action (e.g.
 * "Skip Duplicates & Send Rest"). Resolves 'confirm', 'extra', or 'cancel'.
 */
export function confirmDialogChoice(opts: ConfirmOptions): Promise<ConfirmChoice> {
  return new Promise((resolve) => {
    if (!enqueue) {
      console.warn('[confirmDialog] ConfirmHost not mounted - resolving cancel');
      resolve('cancel');
      return;
    }
    enqueue({ id: ++counter, opts, resolve });
  });
}

/**
 * Show a themed confirmation dialog. Resolves true on confirm, false otherwise.
 * If the host isn't mounted yet (shouldn't happen in-app), resolves false rather
 * than falling back to the native dialog we're intentionally replacing.
 */
export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  return confirmDialogChoice(opts).then((choice) => choice === 'confirm');
}

/**
 * Mount ONCE at the app root. Renders the active confirm and drains the queue.
 */
export function ConfirmHost() {
  const [queue, setQueue] = useState<ConfirmRequest[]>([]);
  const queueRef = useRef<ConfirmRequest[]>([]);

  useEffect(() => {
    enqueue = (req: ConfirmRequest) => {
      queueRef.current = [...queueRef.current, req];
      setQueue(queueRef.current);
    };
    return () => {
      enqueue = null;
      const pending = queueRef.current;
      queueRef.current = [];
      for (const req of pending) {
        req.resolve('cancel');
      }
    };
  }, []);

  const current = queue[0] || null;

  const settle = useCallback((result: ConfirmChoice) => {
    const [head, ...rest] = queueRef.current;
    if (!head) return;
    queueRef.current = rest;
    setQueue(rest);
    head.resolve(result);
  }, []);

  const handleConfirm = useCallback(() => settle('confirm'), [settle]);
  const handleCancel = useCallback(() => settle('cancel'), [settle]);
  const handleExtra = useCallback(() => settle('extra'), [settle]);

  return (
    <ConfirmModal
      key={current?.id ?? 'closed'}
      isOpen={!!current}
      title={current?.opts.title}
      message={current?.opts.message || ''}
      confirmText={current?.opts.confirmText}
      cancelText={current?.opts.cancelText}
      variant={current?.opts.variant}
      cooldownSeconds={current?.opts.cooldownSeconds}
      extraAction={
        current?.opts.extraActionLabel
          ? {
              label: current.opts.extraActionLabel,
              onClick: handleExtra,
            }
          : undefined
      }
      onConfirm={handleConfirm}
      onCancel={handleCancel}
    />
  );
}

export default confirmDialog;
