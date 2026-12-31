import { usePlayerPreference } from '../hooks/usePlayerPreference';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  RATE AUDIT PAGE — Commission & Rake Rate Change History
 * ═══════════════════════════════════════════════════════════════════════════════
 *  Admin page showing all rate changes across commission and rake audit tables.
 *  Filterable by type, agent, and date range.
 */

import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { useAuthUser } from '../hooks/useAuthUser';
import { useToast } from '../components/common/Toast';
import { useVisibleRead } from '../hooks/useVisibleRead';
import { reportError } from '../utils/errorReporter';
import { safeErrorMessage } from '../utils/safeErrorMessage';
import { clubScoped, useFinancialAdminScope } from '../hooks/useFinancialAdminScope';
import ArenaWorkspaceHeader from '../components/lobby/ArenaWorkspaceHeader';
import { titleCase } from '../utils/titleCase';
import { isUUID } from '../utils/clubIdResolver';
import { compactChips, cutFixed } from '../utils/format';
import styles from './RateAuditPage.module.css';

interface RateChange {
  id: string;
  source: 'commission' | 'rake';
  entityId: string; // agent_id or club_id
  entityLabel: string;
  changedBy: string;
  oldRate: number;
  newRate: number;
  rateType: string;
  createdAt: string;
  notes?: string;
}

type FilterType = 'all' | 'commission' | 'rake';

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

const COMMISSION_RATE_TYPES = new Set([
  'rakeback',
  'commission',
  'sub_agent_split',
  'bonus_pct',
  'sub_agent',
  'player',
]);
const RAKE_RATE_TYPES = new Set([
  'rake_pct',
  'rake_cap',
  'bbj_pct',
  'promo_pct',
  'vip_pct',
  'agent_default',
  'platform_default',
]);
const STRICT_RATE = /^(?:0|[1-9]\d*)(?:\.\d+)?$/;

function rateNumber(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && !STRICT_RATE.test(value)) return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function parseRateAuditRows(
  value: unknown,
  source: RateChange['source'],
  expectedClubId: string | null
): RateChange[] {
  if (!Array.isArray(value)) throw new Error(`${titleCase(source)} Rate Rows Were Not Returned`);
  return value.map((row) => {
    if (!isRecord(row)) throw new Error(`${titleCase(source)} Rate Row Was Invalid`);
    const entityId = source === 'commission' ? row.agent_id : row.club_id;
    const oldRate = rateNumber(row.old_rate);
    const newRate = rateNumber(row.new_rate);
    const allowedTypes = source === 'commission' ? COMMISSION_RATE_TYPES : RAKE_RATE_TYPES;
    const maximum = source === 'rake' && row.rate_type === 'rake_cap' ? 1_000_000_000 : 1;
    if (
      typeof row.id !== 'string' ||
      !isUUID(row.id) ||
      typeof entityId !== 'string' ||
      !isUUID(entityId) ||
      typeof row.club_id !== 'string' ||
      !isUUID(row.club_id) ||
      (expectedClubId !== null && row.club_id !== expectedClubId) ||
      typeof row.rate_type !== 'string' ||
      !allowedTypes.has(row.rate_type) ||
      typeof row.created_at !== 'string' ||
      !Number.isFinite(Date.parse(row.created_at)) ||
      oldRate === null ||
      newRate === null ||
      oldRate < 0 ||
      newRate < 0 ||
      oldRate > maximum ||
      newRate > maximum ||
      typeof row.changed_by !== 'string' ||
      !isUUID(row.changed_by) ||
      (row.notes != null && typeof row.notes !== 'string')
    ) {
      throw new Error(`${titleCase(source)} Rate Row Was Invalid`);
    }
    return {
      id: row.id,
      source,
      entityId,
      // The audit rows carry durable IDs, not display names. A UUID fragment
      // is neither a useful identity nor safe operator-facing copy, so keep
      // the exact IDs internal and say plainly that a name was not supplied.
      entityLabel: source === 'commission' ? 'Agent Name Unavailable' : 'Club Name Unavailable',
      changedBy: 'Operator Name Unavailable',
      oldRate,
      newRate,
      rateType: row.rate_type,
      createdAt: row.created_at,
      notes: typeof row.notes === 'string' ? row.notes : undefined,
    };
  });
}

export default function RateAuditPage() {
  const navigate = useNavigate();
  const { user } = useAuthUser();
  const toast = useToast();

  const [storedChanges, setChanges] = useState<RateChange[]>([]);
  const [isLoading, setLoading] = useState(true);
  const [loadedScope, setLoadedScope] = useState<string | null>(null);
  /* A FAILED READ IS NOT "NO RATE HAS EVER CHANGED" (2026-09-10). Both audit
     reads destructured only `data`, so a refused or failed query rendered an
     empty audit table indistinguishable from a clean history. */
  const [storedError, setLoadError] = useState<string | null>(null);
  const [filter, setFilter] = usePlayerPreference<FilterType>('RateAuditPage:filter', 'all');
  const [dateRange, setDateRange] = usePlayerPreference<'all' | '7d' | '30d' | '90d'>(
    'RateAuditPage:dateRange',
    'all'
  );
  /* WHOSE RATES (2026-09-10). This route had no role gate and no club filter,
     so it listed every club's rake-rate changes RLS let the viewer read,
     labelled "Club <uuid>". The scope names the club and the finance role. */
  const scope = useFinancialAdminScope();
  const scopeStatus = scope.status;
  const scopeClubId = scope.clubId;
  const scopePlatformWide = scope.platformWide;

  const readScope = `${user?.id || ''}:${scopeStatus}:${scopeClubId || ''}:${scopePlatformWide}:${dateRange}`;
  const ownsData = loadedScope === readScope;
  const changes = ownsData ? storedChanges : [];
  const loading = !ownsData || isLoading;
  const loadError = ownsData ? storedError : null;

  // These audit tables stay outside replication. Only an authorized, visible
  // page reads its bounded history; late replies cannot cross account or club.
  const loadAuditData = useVisibleRead({
    scopeKey: readScope,
    enabled: Boolean(user?.id) && scopeStatus === 'ready' && scope.userId === user?.id,
    intervalMs: 30_000,
    read: async (signal) => {
      const scopeKey = {
        status: scopeStatus,
        clubId: scopeClubId,
        platformWide: scopePlatformWide,
      };
      const allChanges: RateChange[] = [];
      const windowEnd = new Date();
      const cutoffMs =
        dateRange === '7d'
          ? windowEnd.getTime() - 7 * 86400000
          : dateRange === '30d'
            ? windowEnd.getTime() - 30 * 86400000
            : dateRange === '90d'
              ? windowEnd.getTime() - 90 * 86400000
              : null;
      const cutoff = cutoffMs === null ? null : new Date(cutoffMs).toISOString();
      let commissionQuery = clubScoped(
        supabase
          .from('commission_rate_audit')
          .select('id, agent_id, club_id, changed_by, old_rate, new_rate, rate_type, created_at'),
        /* error bound by commResult below */
        scopeKey
      );
      let rakeQuery = clubScoped(
        supabase
          .from('rake_rate_audit')
          .select('id, club_id, changed_by, old_rate, new_rate, rate_type, created_at, notes'),
        /* error bound by rakeResult below */
        scopeKey
      );
      if (cutoff) {
        commissionQuery = commissionQuery
          .gte('created_at', cutoff)
          .lte('created_at', windowEnd.toISOString());
        rakeQuery = rakeQuery.gte('created_at', cutoff).lte('created_at', windowEnd.toISOString());
      }

      // Both reads run for the club in scope; either failing is a failure of
      // the page, not an empty history.
      const [commResult, rakeResult] = await Promise.all([
        commissionQuery.order('created_at', { ascending: false }).limit(100).abortSignal(signal),
        rakeQuery.order('created_at', { ascending: false }).limit(100).abortSignal(signal),
      ]);
      if (commResult.error) throw commResult.error;
      if (rakeResult.error) throw rakeResult.error;
      allChanges.push(...parseRateAuditRows(commResult.data, 'commission', scopeClubId));
      allChanges.push(...parseRateAuditRows(rakeResult.data, 'rake', scopeClubId));

      // Sort all by date descending
      allChanges.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

      return allChanges;
    },
    onData: (allChanges) => {
      setChanges(allChanges);
      setLoadError(null);
      setLoading(false);
      setLoadedScope(readScope);
    },
    onError: (err) => {
      reportError(err, 'RateAuditPage.Load_failed');
      setChanges([]);
      setLoadError(
        safeErrorMessage(err, 'The Rate Audit Could Not Be Loaded. Nothing Has Been Changed.')
      );
      setLoading(false);
      setLoadedScope(readScope);
      toast.error('Failed to load rate audit data');
    },
    onReset: () => {
      setChanges([]);
      setLoadError(null);
      setLoading(true);
      setLoadedScope(null);
    },
  });

  const filteredByType = filter === 'all' ? changes : changes.filter((c) => c.source === filter);
  const filtered = filteredByType;

  const formatRate = (rate: number, source: string, rateType: string): string => {
    if (source === 'rake' && rateType === 'rake_cap') return `${compactChips(rate)} Chips`;
    if (source === 'rake') return `${cutFixed(rate * 10000, 1)}‱`; // basis points for rake
    return `${cutFixed(rate * 100, 1)}%`;
  };

  const formatDate = (dateStr: string): string => {
    return new Date(dateStr).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  const getRateDirection = (
    oldR: number,
    newR: number
  ): { label: string; ink: 'red' | 'green' | 'muted' } => {
    if (newR > oldR) return { label: 'Increased To', ink: 'red' };
    if (newR < oldR) return { label: 'Decreased To', ink: 'green' };
    return { label: 'Unchanged At', ink: 'muted' };
  };

  if (scope.status !== 'ready' || scope.userId !== user?.id) {
    return (
      <main className={`arena-workspace ${styles.page}`} data-lobby-view="compact">
        <ArenaWorkspaceHeader
          area="finance"
          title="Rate Audit Trail"
          context="Financial Access"
          subtitle={scope.status === 'loading' ? 'Checking' : 'Closed'}
        />
        <section className="arena-case">
          <h2 className="arena-section-title">Verify Club Access</h2>
          <p role="status">{scope.message || 'Verifying Your Financial Access'}</p>
          <div className="arena-switch">
            <button type="button" onClick={scope.reload} disabled={scope.status === 'loading'}>
              {scope.status === 'loading' ? 'Checking' : 'Retry Access'}
            </button>
          </div>
        </section>
      </main>
    );
  }

  return (
    <main className={`arena-workspace ${styles.page}`} data-lobby-view="compact">
      <ArenaWorkspaceHeader
        area="finance"
        title="Rate Audit Trail"
        context={scopePlatformWide ? 'Platform Rates' : 'Club Rates'}
        subtitle={
          <>
            <span>{loading ? 'Reading' : loadError ? 'Error' : `${filtered.length} Changes`}</span>
            <span>Audit Filters</span>
          </>
        }
        summary="Commission And Rake Rate Change History. Filter By Rate Type And Reading Window."
        steps={[
          {
            title: 'Filters',
            body: 'Choose Commission Or Rake Changes, And How Far Back To Read.',
            target: '[aria-label="Audit Filters"]',
          },
        ]}
      />
      <section className={styles.filters} aria-label="Audit Filters">
        <div className="arena-switch" role="group" aria-label="Rate Type">
          {(['all', 'commission', 'rake'] as FilterType[]).map((value) => (
            <button
              key={value}
              type="button"
              className={styles.filterWord}
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
            >
              {value === 'all' ? 'All' : titleCase(value)}
            </button>
          ))}
        </div>
        <div className="arena-switch" role="group" aria-label="Reading Window">
          {(
            [
              ['all', 'All Dates'],
              ['7d', 'Seven Days'],
              ['30d', 'Thirty Days'],
              ['90d', 'Ninety Days'],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              className={styles.filterWord}
              aria-pressed={dateRange === value}
              onClick={() => setDateRange(value)}
            >
              {label}
            </button>
          ))}
        </div>
      </section>

      <section className="arena-case" aria-label="Rate Changes">
        <h2 className="arena-section-title">
          Rate Changes<small>Staff Only</small>
        </h2>
        {loading ? (
          <p role="status">Reading Rate History For This Authorized Scope</p>
        ) : loadError ? (
          <div role="alert">
            <p>{loadError}</p>
            <div className="arena-switch">
              <button type="button" className={styles.litAction} onClick={loadAuditData}>
                Retry
              </button>
            </div>
          </div>
        ) : filtered.length === 0 ? (
          <div role="status">
            <p>No Rate Changes Recorded Yet</p>
            <p>Rate Changes Will Appear Here When Commission Or Rake Rates Are Modified</p>
          </div>
        ) : (
          <div className="lobby-rows">
            {filtered.map((change) => {
              const direction = getRateDirection(change.oldRate, change.newRate);
              return (
                <details key={`${change.source}:${change.id}`}>
                  <summary className="lobby-row">
                    <strong>{titleCase(change.rateType.replace(/_/g, ' '))}</strong>
                    <span>
                      <time dateTime={change.createdAt}>{formatDate(change.createdAt)}</time> · From{' '}
                      <span>{formatRate(change.oldRate, change.source, change.rateType)}</span>
                    </span>
                    <b data-ink={direction.ink}>
                      <small>{direction.label}</small>
                      {formatRate(change.newRate, change.source, change.rateType)}
                    </b>
                  </summary>
                  <div className={styles.identityLine}>
                    <strong>{titleCase(change.source)} History</strong>
                    <span>
                      {titleCase(change.entityLabel)} · {titleCase(change.changedBy)}
                    </span>
                    {change.notes && <span>{titleCase(change.notes)}</span>}
                  </div>
                </details>
              );
            })}
          </div>
        )}
      </section>
      {!loading && !loadError && (
        <section className={`arena-case ${styles.summary}`}>
          <h2 className="arena-section-title">Change Summary</h2>
          <dl>
            <div>
              <dt>Changes</dt>
              <dd>{filtered.length}</dd>
            </div>
            <div>
              <dt>Increases</dt>
              <dd>{filtered.filter((row) => row.newRate > row.oldRate).length}</dd>
            </div>
            <div>
              <dt>Decreases</dt>
              <dd>{filtered.filter((row) => row.newRate < row.oldRate).length}</dd>
            </div>
          </dl>
        </section>
      )}
      <div className="arena-switch">
        <button type="button" onClick={() => navigate(-1)}>
          Back
        </button>
      </div>
    </main>
  );
}
