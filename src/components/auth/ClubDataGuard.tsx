import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { useAuthUser } from '../../hooks/useAuthUser';
import { LoadingState, PermissionState } from '../common/EmptyState';
import { fetchClubDataScope, type ClubDataScope } from '../../hooks/useClubDataScope';

/** The footer's session cache is navigation only. Data routes ask again. */
export default function ClubDataGuard({
  children,
  wholeClub = false,
}: {
  children: ReactNode | ((scope: NonNullable<ClubDataScope>) => ReactNode);
  wholeClub?: boolean;
}) {
  const { clubId } = useParams<{ clubId: string }>();
  const { user, isHydrating } = useAuthUser();
  const navigate = useNavigate();
  const key = JSON.stringify([user?.id, clubId, wholeClub]);
  const [verdict, setVerdict] = useState<{ key: string; scope: ClubDataScope } | null>(null);

  useEffect(() => {
    let dead = false;
    if (!user?.id || !clubId || isHydrating) return;
    void (async () => {
      // A fresh database answer, shared with the footer's read in flight.
      // An unknown permission never opens private reports.
      const scope: ClubDataScope = (await fetchClubDataScope(user.id, clubId)) ?? null;
      if (!dead) setVerdict({ key, scope });
    })();
    return () => {
      dead = true;
    };
  }, [key, user?.id, clubId, isHydrating]);

  if (isHydrating) {
    return <LoadingState message="Checking Your Data Access" />;
  }
  if (!user?.id || !clubId) {
    return (
      <PermissionState
        description="Only Owners, CO-Owners, Admins And Agents Can Open Data. Agents Can See Only Themselves And Their Downline."
        onBack={() => navigate(-1)}
      />
    );
  }
  if (!verdict || verdict.key !== key) {
    return <LoadingState message="Checking Your Data Access" />;
  }
  if (!verdict.scope) {
    return (
      <PermissionState
        description="Only Owners, CO-Owners, Admins And Agents Can Open Data. Agents Can See Only Themselves And Their Downline."
        onBack={() => navigate(-1)}
      />
    );
  }
  if (wholeClub && verdict.scope === 'downline') {
    return <Navigate to={`/clubs/${clubId}/data`} replace />;
  }
  // Account changes retire the entire report tree, including all private state.
  return (
    <Fragment key={key}>
      {typeof children === 'function' ? children(verdict.scope) : children}
    </Fragment>
  );
}
