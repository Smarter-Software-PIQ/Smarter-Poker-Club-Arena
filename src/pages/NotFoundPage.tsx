import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArenaEmptyState } from '../components/common/EmptyStateArena';
import ArenaWorkspaceHeader from '../components/lobby/ArenaWorkspaceHeader';
import { usePageTitle } from '../hooks/usePageTitle';
import { IS_NATIVE_BUILD } from '../lib/appBase';
import { DEV_BUILD_ID, runningBuildId } from '../lib/buildIdentity';
import { hasLiveTables } from '../lib/liveTableHold';
import { hardReload, readServedBuildInfo } from '../utils/lazyWithRetry';
import './NotFoundPage.css';

export const NOT_FOUND_RELOADED_FOR_KEY = 'ca-not-found-reloaded-for';

/**
 * A route failure is still part of the product experience.
 *
 * Keep the invalid path visible in the browser for diagnosis, but provide
 * deterministic exits instead of a generic blue 404 card that visually forks
 * from the rest of Club Arena.
 *
 * When a deep link to a newly shipped route (such as /chip-review/:caseId)
 * opens in a tab or cached shell still running an older build, check
 * build-info.json once and reload into the served build (at most once per
 * served SHA, never while a live table is open) before declaring a 404.
 *
 * 2026-11-28 #SmarterDesign (player pages batch P7): wears the arena workspace
 * with ArenaWorkspaceHeader, a thin chrome case and ArenaEmptyState.
 */
export default function NotFoundPage() {
  usePageTitle('Page Not Found');
  const navigate = useNavigate();
  const [reloading, setReloading] = useState(false);

  useEffect(() => {
    if (IS_NATIVE_BUILD) return;
    const currentBuild = runningBuildId();
    if (!currentBuild || currentBuild === DEV_BUILD_ID) return;
    if (hasLiveTables()) return;

    let cancelled = false;
    void readServedBuildInfo().then((served) => {
      if (cancelled || !served || served.sha === currentBuild) return;
      if (hasLiveTables()) return;
      try {
        if (window.sessionStorage.getItem(NOT_FOUND_RELOADED_FOR_KEY) === served.sha) return;
        window.sessionStorage.setItem(NOT_FOUND_RELOADED_FOR_KEY, served.sha);
      } catch {
        return;
      }
      setReloading(true);
      hardReload();
    });
    return () => {
      cancelled = true;
    };
  }, []);

  if (reloading) {
    return (
      <main className="arena-workspace not-found-page">
        <ArenaWorkspaceHeader
          area="operations"
          title="Updating Club Arena"
          summary="A Newer Club Arena Release Is Available For This Link. Loading It Now."
        />
        <div className="arena-case arena-ops-case not-found-page__case">
          <ArenaEmptyState
            icon="..."
            eyebrow="New Release Detected"
            title="Opening The Latest Version"
            description="Reloading Once So This Link Opens Against The Current Production Build."
          />
        </div>
      </main>
    );
  }

  return (
    <main className="arena-workspace not-found-page">
      <ArenaWorkspaceHeader
        area="operations"
        title="Page Not Found"
        summary="The Address You Opened Does Not Match Any Active Club Arena Page. Return To Club Arena Or Go Back To Your Previous Screen."
      />
      <div className="arena-case arena-ops-case not-found-page__case">
        <ArenaEmptyState
          icon="404"
          eyebrow="Route Not Found"
          title="This Arena Door Is Closed"
          /* The path stays in the address bar. Printed here it went through the
             card's Title Case and read "/clubs/shark-Club/leaderboard", a path
             that does not exist (2026-10-17). */
          description="No Current Page Matches This Address. The Destination May Have Moved, Or The Link May Be Incomplete."
          action={{
            label: 'Return To Club Arena',
            onClick: () => navigate('/', { replace: true }),
          }}
          secondaryAction={{ label: 'Go Back', onClick: () => navigate(-1) }}
        />
      </div>
    </main>
  );
}
