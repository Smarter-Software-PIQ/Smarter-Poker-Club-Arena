/**
 * Mounted once beside <Routes> (App.tsx). Loads the "Protect Your Club"
 * prompt (StaffTwoFactorPrompt.tsx, with the enrolment dialog behind it) only
 * when the path is a staff area, so a player's pages and the entry bundle
 * carry none of it. 2026-12-11.
 */
import { lazy, Suspense } from 'react';
import { useLocation } from 'react-router-dom';

const STAFF_AREA =
  /^\/(?:clubs\/[^/]+\/(?:operations|finance|control|members|settings|cashier|data|applicants|agents|table-management|change-history|roster-export|settlement|agent-dashboard)|cashier|admin|agent-management)(?:\/|$)/;

const StaffTwoFactorPromptView = lazy(() =>
  import('./StaffTwoFactorPrompt').then((m) => ({ default: m.StaffTwoFactorPromptView }))
);

export function StaffTwoFactorPromptGate() {
  const { pathname } = useLocation();
  if (!STAFF_AREA.test(pathname)) return null;
  return (
    <Suspense fallback={null}>
      <StaffTwoFactorPromptView pathname={pathname} />
    </Suspense>
  );
}

export default StaffTwoFactorPromptGate;
