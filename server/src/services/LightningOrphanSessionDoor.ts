/**
 * WAVE 2 LIGHTNING ORPHANED POOL SESSION REAPER DOOR (2026-12-22).
 *
 * Lives under server/src/services/ to honor ALightningHandsCardsAndMoneyStayWithTheirOwners:
 * invokes public.fn_ca_lightning_reap_orphaned_sessions(p_reason) once after
 * engine restart stabilization so ghost open lightning_pool_session rows whose
 * anchor seat vanished before shutdown are closed cleanly. Fails closed and
 * quietly if the SQL RPC has not been applied yet (deploy window safety).
 */
import { supabase } from './supabase/client.js';
import { isMissingFunctionError } from '../lightning/rpcErrors.js';
import { isMaintenanceFrozen } from '../maintenance/freezeState.js';
import { reportError } from './errorReporter.js';

export interface LightningOrphanReapResult {
  status: 'ok' | 'deferred' | 'unavailable' | 'error';
  reaped: number;
  skippedActive: number;
}

export interface LightningOrphanReapDeps {
  rpc?: (
    fn: string,
    args?: Record<string, unknown>
  ) => Promise<{ data: unknown; error: { code?: string; message?: string } | null }>;
  onError?: (err: unknown, context: string) => void;
  frozen?: () => boolean;
}

export async function reapOrphanedLightningSessions(
  reason = 'engine_restart',
  deps: LightningOrphanReapDeps = {}
): Promise<LightningOrphanReapResult> {
  if ((deps.frozen ?? isMaintenanceFrozen)()) {
    return { status: 'deferred', reaped: 0, skippedActive: 0 };
  }
  const rpc =
    deps.rpc ??
    (async (fn, args) => {
      const res = await supabase.rpc(fn, args ?? {});
      return { data: res.data, error: res.error };
    });
  try {
    const { data, error } = await rpc('fn_ca_lightning_reap_orphaned_sessions', {
      p_reason: reason,
    });
    if (error) {
      if (isMissingFunctionError(error)) {
        return { status: 'unavailable', reaped: 0, skippedActive: 0 };
      }
      (deps.onError ?? reportError)(error, 'lightning.reap_orphaned_sessions_failed');
      return { status: 'error', reaped: 0, skippedActive: 0 };
    }
    const row = Array.isArray(data) ? data[0] : data;
    const rec = row && typeof row === 'object' ? (row as Record<string, unknown>) : {};
    // SQL returns { ok, closed, session_ids, reason } (and alias 'reaped' in Wave 3)
    const reapedCount = Number(rec.closed ?? rec.reaped ?? 0) || 0;
    const skippedActive = Number(rec.skipped_active ?? 0) || 0;
    if (reapedCount > 0) {
      console.log(
        `[LightningOrphanReap] closed ${reapedCount} orphaned Lightning pool session(s) (${reason})`
      );
    }
    return {
      status: 'ok',
      reaped: reapedCount,
      skippedActive,
    };
  } catch (err) {
    if (isMissingFunctionError(err)) {
      return { status: 'unavailable', reaped: 0, skippedActive: 0 };
    }
    (deps.onError ?? reportError)(err, 'lightning.reap_orphaned_sessions_threw');
    return { status: 'error', reaped: 0, skippedActive: 0 };
  }
}
