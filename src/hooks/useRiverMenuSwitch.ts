import { useLayoutEffect, useState } from 'react';
import { masterBus } from '../core/MasterBus';
import { readRiverOptions, saveRiverOptions } from '../components/table/riverPreferences';
import {
  ALL_IN_SQUEEZE_VIP_REQUIRED_MESSAGE,
  squeezeSessionOffer,
} from '../presentation/cardPresentation/squeezeEligibility';
import { isPurchasable, loadFeaturePricing } from '../services/featurePricingLoader';
import { SQUEEZE_FEATURE, useSqueezeSession } from './useSqueezeSession';
import type { useVIPStatus } from './useVIP';

function notify(message: string) {
  masterBus.emit('SHOW_TOAST', { severity: 'info', message, source: 'RiverMenuSwitch' });
}

async function explainAccess() {
  try {
    const prices = await loadFeaturePricing();
    const offer = isPurchasable(SQUEEZE_FEATURE)
      ? squeezeSessionOffer(prices[SQUEEZE_FEATURE].costWithoutVip)
      : null;
    notify(offer ?? ALL_IN_SQUEEZE_VIP_REQUIRED_MESSAGE);
  } catch {
    notify(ALL_IN_SQUEEZE_VIP_REQUIRED_MESSAGE);
  }
}

/** Both menus write the same account preference the board and full settings read.
 * Instant is a separate local choice. Explicitly turning the peel on restores
 * Standard only for the current scope, preserving the other options. */
export function useRiverMenuSwitch(
  open: boolean,
  userId: string | null | undefined,
  stored: boolean,
  toggleSetting: (key: typeof SQUEEZE_FEATURE) => void,
  vip: ReturnType<typeof useVIPStatus>,
  tableId?: string
) {
  const session = useSqueezeSession(userId, open && vip.known && !vip.isVIP);
  const [instant, setInstant] = useState(false);
  useLayoutEffect(() => {
    setInstant(open && readRiverOptions(tableId).speed === 'Instant');
  }, [open, tableId]);
  const allowed = vip.isVIP || session;
  const checked = !!userId && stored && allowed && !instant;
  const toggle = () => {
    if (!userId || !open) return;
    if (!vip.known) {
      vip.refresh();
      notify('Checking River Squeeze Access');
      return;
    }
    if (!allowed) {
      void explainAccess();
      return;
    }
    if (instant) {
      const options = readRiverOptions(tableId);
      if (!saveRiverOptions({ ...options, speed: 'Standard' }, tableId)) {
        notify('Unable To Save The River Peel Speed');
        return;
      }
      setInstant(false);
      if (stored) return;
    }
    toggleSetting(SQUEEZE_FEATURE);
  };
  return { checked, toggle };
}
