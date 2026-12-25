import { Suspense, useRef } from 'react';
import { useParams } from 'react-router-dom';
import RewardGateway from '../member-rewards/RewardGateway';
import { useUserStore } from '../../stores/useUserStore';
import { AuthGuard } from '../auth/AuthGuard';
import { PageErrorBoundary } from '../common/PageErrorBoundary';
import { lazyWithRetry } from '../../utils/lazyWithRetry';
import type { Tier } from '../../services/DailyChallengeService';
import {
  DailyChallengesAuthLoading,
  DailyChallengesCrashFallback,
} from './DailyChallengesRouteFallback';

const DailyChallengesPage = lazyWithRetry(() => import('../../pages/DailyChallengesPage'));

function AccountChallengeCycles({ accountId }: { accountId: string | null }) {
  const { cycle } = useParams();
  // The Daily reward gateway replaces the dashboard when entering or leaving
  // Daily. Keep keyboard intent above both branches until the new tab mounts.
  // This shell is keyed to the account, so intent never transfers to a new player.
  const cycleFocusRequest = useRef<Tier | null>(null);
  const page = (
    <DailyChallengesPage key={accountId ?? 'signed-out'} cycleFocusRequest={cycleFocusRequest} />
  );
  return cycle === 'weekly' || cycle === 'monthly' ? (
    page
  ) : (
    <RewardGateway lane="missions" inline>
      {page}
    </RewardGateway>
  );
}

/**
 * Route-local shell for every Daily Challenges cycle.
 *
 * Keeping this wrapper lazy prevents its cinematic loading and recovery graph
 * from entering Club Arena's universal first-load bundle. The nested suspense
 * boundary also keeps that same approved master on screen while the full
 * challenge ledger chunk is fetched for an already-authenticated player.
 */
export default function DailyChallengesRoute() {
  const accountId = useUserStore((state) => state.user?.id ?? null);
  return (
    <AuthGuard loadingFallback={<DailyChallengesAuthLoading />}>
      <PageErrorBoundary
        pageName="Daily Challenges"
        fallback={({ error, retry }) => (
          <DailyChallengesCrashFallback error={error} onRetry={retry} />
        )}
      >
        <Suspense fallback={<DailyChallengesAuthLoading />}>
          <AccountChallengeCycles key={accountId ?? 'signed-out'} accountId={accountId} />
        </Suspense>
      </PageErrorBoundary>
    </AuthGuard>
  );
}
