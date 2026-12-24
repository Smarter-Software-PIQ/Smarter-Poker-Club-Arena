/**
 * REFERRERS READY FOR AGENT, IN #SMARTERDESIGN (Dan 2026-12-24)
 *
 * The first version printed glowing words on bare black. Dan: "it doesn't look
 * anything like any of the other smarter.poker pages." This wears the same
 * arena workspace as the rest of Agent Management: chrome cases, chrome meters,
 * chrome ledger rows and chrome keys from ArenaWorkspace.css and ArenaOps.css.
 *
 * A player appears here once 4 of their referrals verify, asked or not, with
 * how many really played. Red is a reason to look, never a verdict.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  getClubReferralOwnerOverview,
  promoteReferrerToAgent,
  reviewClubReferralAgentRequest,
  type ClubReferralOwnerOverview,
} from '../../services/ClubReferralRakeService';
import { avatarService } from '../../services/AvatarService';
import { getAvatarWithFallback, handleAvatarImageError } from '../../utils/avatarGenerator';
import { resolveClubUUID } from '../../utils/clubIdResolver';
import { compactChips } from '../../utils/format';
import { ArenaReadings, ArenaState, type ArenaReading } from '../ops/ArenaOps';
import './AgentReferralCases.css';

interface Referrer {
  userId: string;
  name: string;
  requestId: string | null;
  verified: number;
  total: number | null;
  played: number;
  sharedDevice: number;
  sharedIp: number;
}

/** Those who asked first, then everyone else who reached four. */
function referrersOf(overview: ClubReferralOwnerOverview): Referrer[] {
  const asked = new Map(overview.pendingRequests.map((r) => [r.userId, r]));
  const known = overview.fourPlusPlayers.map((p) => ({
    userId: p.userId,
    name: p.playerName,
    requestId: asked.get(p.userId)?.id ?? null,
    verified: p.verified,
    total: p.total,
    played: p.played,
    sharedDevice: p.sharedDevice,
    sharedIp: p.sharedIp,
  }));
  const listed = new Set(known.map((p) => p.userId));
  const rest = overview.pendingRequests
    .filter((r) => !listed.has(r.userId))
    .map((r) => ({
      userId: r.userId,
      name: r.playerName,
      requestId: r.id,
      verified: r.referralCountAtRequest,
      total: null,
      played: 0,
      sharedDevice: 0,
      sharedIp: 0,
    }));
  return [...known, ...rest].sort((a, b) => Number(!a.requestId) - Number(!b.requestId));
}

function readingsOf(p: Referrer): ArenaReading[] {
  if (p.total === null) return [{ id: 'verified', label: 'Verified', value: p.verified }];
  return [
    { id: 'verified', label: 'Verified', value: p.verified, sub: `Of ${p.total} Referred` },
    {
      id: 'played',
      label: 'Played',
      value: p.played,
      sub: `Of ${p.total} Referred`,
      tone: p.played * 2 >= p.total ? 'live' : 'danger',
    },
    {
      id: 'device',
      label: 'Same Device',
      value: p.sharedDevice,
      sub: 'Players',
      tone: p.sharedDevice > 0 ? 'danger' : undefined,
    },
    {
      id: 'ip',
      label: 'Same IP',
      value: p.sharedIp,
      sub: 'Players',
      tone: p.sharedIp > 0 ? 'danger' : undefined,
    },
  ];
}

interface Props {
  clubId: string;
  /** Who already is an Agent here. Their role and rate stay as the player page set them. */
  agentUserIds?: string[];
  onApproved?: () => void;
}

export function AgentReferralCases({ clubId, agentUserIds = [], onApproved }: Props) {
  const [overview, setOverview] = useState<ClubReferralOwnerOverview | null>(null);
  const [portraits, setPortraits] = useState<Map<string, string>>(new Map());
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [club, setClub] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const latest = useRef(0);

  const load = useCallback(async () => {
    const turn = ++latest.current;
    // The route may carry a club's name; the database answers only to its id.
    const id = await resolveClubUUID(clubId).catch(() => null);
    const next = id ? await getClubReferralOwnerOverview(id) : null;
    if (turn !== latest.current) return;
    setClub(id);
    setState(next ? 'ready' : 'error');
    if (!next) return;
    setOverview(next);
    const faces = await avatarService.getUserAvatars(referrersOf(next).map((p) => p.userId));
    if (turn === latest.current) setPortraits(faces);
  }, [clubId]);

  useEffect(() => {
    void load();
    return () => {
      latest.current += 1;
    };
  }, [load]);

  const isAgent = (player: Referrer) => agentUserIds.includes(player.userId);

  const act = async (player: Referrer, approve: boolean) => {
    if (busy || !club) return;
    const key = `${approve ? 'approve' : 'decline'}:${player.userId}`;
    if (confirming !== key) {
      setConfirming(key);
      return;
    }
    setConfirming(null);
    setBusy(player.userId);
    setResult(null);
    const res = player.requestId
      ? await reviewClubReferralAgentRequest(player.requestId, approve ? 'approved' : 'declined')
      : await promoteReferrerToAgent(club, player.userId);
    setBusy(null);
    if (!res.success) {
      setResult({ ok: false, text: res.error || 'That Did Not Go Through. Try Again.' });
      return;
    }
    setResult({
      ok: true,
      text: approve
        ? isAgent(player)
          ? `${res.attachedPlayers ?? 0} Players Moved Under ${player.name}. Their Percentage Did Not Change.`
          : `${player.name} Is Now A 40% Agent With ${res.attachedPlayers ?? 0} Players.`
        : `${player.name}'s Request Was Declined.`,
    });
    if (approve) onApproved?.();
    await load();
  };

  if (state === 'loading' && !overview) {
    return (
      <section className="arena-case arena-ops-case" aria-label="Ready For Agent">
        <h2 className="arena-section-title">Ready For Agent</h2>
        <ArenaState tone="loading" title="Reading Referrals" />
      </section>
    );
  }
  if (!overview) {
    return (
      <section className="arena-case arena-ops-case" aria-label="Ready For Agent">
        <h2 className="arena-section-title">Ready For Agent</h2>
        <ArenaState
          tone="error"
          title="Referrals Could Not Be Read"
          actions={
            <button type="button" onClick={() => void load()}>
              Try Again
            </button>
          }
        />
      </section>
    );
  }

  const players = referrersOf(overview);
  const waiting = players.filter((p) => p.requestId).length;
  const promo = overview.promoSummary;

  return (
    <>
      <section className="arena-case arena-ops-case" aria-label="Ready For Agent">
        <h2 className="arena-section-title">
          Ready For Agent
          <small>{waiting > 0 ? `${waiting} Waiting On You` : '4+ Verified Referrals'}</small>
        </h2>
        {result && (
          <p
            className="agent-ref__result"
            data-ok={result.ok}
            role={result.ok ? 'status' : 'alert'}
          >
            {result.text}
          </p>
        )}
        {players.length === 0 ? (
          <ArenaState
            tone="empty"
            title="Nobody Yet"
            message="A Player Shows Here Once 4 Of Their Referrals Verify Phone And Email."
          />
        ) : (
          <ul className="arena-ops-rows arena-ops-rows--single">
            {players.map((p) => {
              const working = busy === p.userId;
              return (
                <li key={p.userId} className="arena-ledger-row agent-ref__row">
                  <div className="agent-ref__who">
                    <span className="agent-ref__portrait">
                      <img
                        src={
                          portraits.get(p.userId) ?? getAvatarWithFallback(null, p.userId, p.name)
                        }
                        alt=""
                        onError={handleAvatarImageError}
                      />
                    </span>
                    <span className="agent-ref__name">
                      <strong>{p.name}</strong>
                      <small data-asked={p.requestId !== null}>
                        {isAgent(p)
                          ? 'Already An Agent, Players Not Moved Yet'
                          : p.requestId
                            ? 'Asked To Be A 40% Agent'
                            : 'Has Not Asked Yet'}
                      </small>
                    </span>
                  </div>
                  <ArenaReadings readings={readingsOf(p)} label={`${p.name} Referrals`} />
                  <div className="arena-switch arena-ops-keys arena-ops-primary">
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => void act(p, true)}
                    >
                      {working
                        ? 'Working'
                        : confirming === `approve:${p.userId}`
                          ? 'Tap Again To Confirm'
                          : isAgent(p)
                            ? 'Move Their Players'
                            : p.requestId
                              ? 'Approve 40% Agent'
                              : 'Make 40% Agent'}
                    </button>
                    {/* Any role, any percentage, rakeback and credit: the player page. */}
                    <Link to={`/clubs/${clubId}/members/${p.userId}`}>Role And Percentage</Link>
                    {/* World Hub's messenger opens a conversation from recipientId, and only that. */}
                    <a href={`/hub/messenger?recipientId=${encodeURIComponent(p.userId)}`}>
                      Message
                    </a>
                    {p.requestId && (
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => void act(p, false)}
                      >
                        {confirming === `decline:${p.userId}` ? 'Tap Again To Decline' : 'Decline'}
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="arena-case arena-ops-case" aria-label="Monday Referral Payout">
        <h2 className="arena-section-title">
          Monday Referral Payout<small>Paid Automatically</small>
        </h2>
        <ArenaReadings
          label="Monday Referral Payout"
          readings={[
            {
              id: 'due',
              label: 'Due Monday',
              value: compactChips(overview.upcomingMondayLiability),
            },
            {
              id: 'treasury',
              label: 'Club Treasury',
              value: compactChips(overview.clubTreasury),
              tone: overview.treasuryShortfall > 0 ? 'danger' : undefined,
            },
            {
              id: 'held',
              label: 'Held Unverified',
              value: compactChips(overview.unverifiedHeldTotal),
            },
            { id: 'paid', label: 'Paid To Date', value: compactChips(overview.totalPaidToDate) },
          ]}
        />
        {overview.treasuryShortfall > 0 && (
          <p className="agent-ref__result" data-ok={false} role="alert">
            Add {compactChips(overview.treasuryShortfall)} Chips To The Treasury Before Monday.
          </p>
        )}
      </section>

      {promo && promo.decemberSignups > 0 && (
        <section className="arena-case arena-ops-case" aria-label="December Signups">
          <h2 className="arena-section-title">
            December Signups<small>Dec 23 To 31</small>
          </h2>
          <ArenaReadings
            label="December Signups"
            readings={[
              { id: 'signed', label: 'Signed Up', value: promo.decemberSignups },
              { id: 'phone', label: 'Phone Verified', value: promo.phoneVerified },
              {
                id: 'chips',
                label: 'Free 25 Owed',
                value: promo.freeChipsOwed,
                sub: `${promo.freeChipsPaid} Paid`,
                tone: promo.freeChipsOwed > 0 ? 'danger' : 'live',
              },
              { id: 'vip', label: '1 USD VIP', value: promo.vipDollarSignups },
            ]}
          />
          {promo.freeChipsOwed > 0 && (
            <p className="arena-ops-copy">
              Owed Chips Are Paid The Next Time Each Player Opens The App.
            </p>
          )}
        </section>
      )}
    </>
  );
}

export default AgentReferralCases;
