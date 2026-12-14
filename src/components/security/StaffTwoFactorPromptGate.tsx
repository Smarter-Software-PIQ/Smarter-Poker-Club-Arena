/**
 * Mounted in AppLayout between navigation and main content. Loads the "Protect Your Club"
 * prompt (StaffTwoFactorPrompt.tsx, with the enrolment dialog behind it) only
 * when the path is a staff area and the cached local account has not already
 * opted out ("No") or been prompted today, so a player's pages, the entry
 * bundle, and opted-out staff carry none of it. 2026-12-11 (updated 2026-12-12).
 */
import { Suspense, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { readLocalSession } from '../../lib/authUtils';
import {
  STAFF_AREA,
  promptDay,
  promptDeclined,
  safeLocalStore,
  shouldSkipPrompt,
} from '../../lib/secondFactor/staffPrompt';
import { lazyWithRetry } from '../../utils/lazyWithRetry';

const StaffTwoFactorPromptView = lazyWithRetry(() =>
  import('./StaffTwoFactorPrompt').then((m) => ({ default: m.StaffTwoFactorPromptView }))
);

export function StaffTwoFactorPromptGate() {
  const { pathname } = useLocation();
  const mountedRef = useRef(false);

  if (!STAFF_AREA.test(pathname)) {
    mountedRef.current = false;
    return null;
  }

  const cachedUserId = readLocalSession({ allowExpired: true })?.userId;
  const store = safeLocalStore();
  if (cachedUserId) {
    if (promptDeclined(store, cachedUserId)) {
      mountedRef.current = false;
      return null;
    }
    if (!mountedRef.current && shouldSkipPrompt(store, cachedUserId, promptDay())) {
      return null;
    }
  }

  mountedRef.current = true;
  return (
    <Suspense fallback={null}>
      <StaffTwoFactorPromptView pathname={pathname} />
    </Suspense>
  );
}

export default StaffTwoFactorPromptGate;
