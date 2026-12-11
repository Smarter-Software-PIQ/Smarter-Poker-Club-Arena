import type { CashierAction } from '../components/wallet/CashierActions';

const CASHIER_FORM_TIMING = 'cashier_form_ready';
const MAX_CASHIER_FORM_ENTRIES = 64;

export type CashierFormTiming = Readonly<{
  action: CashierAction;
  startedAt: number;
}>;

/** Capture the action at the user's explicit decision to open its form. */
export function beginCashierFormTiming(action: CashierAction): CashierFormTiming | null {
  try {
    const startedAt = globalThis.performance.now();
    if (Number.isFinite(startedAt) && startedAt >= 0) return { action, startedAt };
  } catch {
    /* Diagnostics cannot interfere with opening a Cashier form. */
  }
  return null;
}

/** Record the matching form's React commit on the local Performance Timeline. */
export function recordCashierFormReady(sample: CashierFormTiming, action: CashierAction): void {
  if (sample.action !== action) return;
  try {
    const timeline = globalThis.performance;
    const end = timeline.now();
    if (!(end >= sample.startedAt)) return;
    if (
      timeline.getEntriesByName(CASHIER_FORM_TIMING, 'measure').length >= MAX_CASHIER_FORM_ENTRIES
    )
      timeline.clearMeasures(CASHIER_FORM_TIMING);
    timeline.measure(CASHIER_FORM_TIMING, {
      start: sample.startedAt,
      end,
      detail: { action },
    });
  } catch {
    /* A missing or incompatible browser timer cannot fail the interaction. */
  }
}
