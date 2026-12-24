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
  approveReferralAgent,
  getClubGrowthOverview,
  getClubReferralOwnerOverview,
  reviewClubReferralAgentRequest,
  type ClubGrowthOverview,
  type ClubReferralOwnerOverview,
} from '../../services/ClubReferralRakeService';
import { avatarService } from '../../services/AvatarService';
import { getAvatarWithFallback, handleAvatarImageError } from '../../utils/avatarGenerator';
import { resolveClubUUID } from '../../utils/clubIdResolver';
import { compactChips } from '../../utils/format';
import { ArenaReadings, ArenaState, type ArenaReading } from '../ops/ArenaOps';
import { AgentGrowthCases } from './AgentGrowthCases';
import './AgentReferralCases.css';

const RATES = [30, 35, 40];
const DEFAULT_RATE = 40;

/** 1 to 70, at most two decimals: what the database accepts. Null is not a percentage. */
function percentOf(typed: string): number | null {
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(typed.trim())) return null;
  const value = Number(typed);
  return value >= 1 && value <= 70 ? value : null;
}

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
  const [growth, setGrowth] = useState<ClubGrowthOverview | null>(null);
  /** What the owner picked for a player: one of the keys, or typed. */
  const [rates, setRates] = useState<Record<string, { typed: string; other: boolean }>>({});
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
    const [next, grown] = id
      ? await Promise.all([getClubReferralOwnerOverview(id), getClubGrowthOverview(id)])
      : [null, null];
    if (turn !== latest.current) return;
    setClub(id);
    setState(next ? 'ready' : 'error');
    if (!next) return;
    setOverview(next);
    setGrowth(grown);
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

  const rateOf = (userId: string) => rates[userId] ?? { typed: String(DEFAULT_RATE), other: false };
  const pick = (userId: string, typed: string, other: boolean) => {
    // A changed percentage is a new decision: the first tap no longer counts.
    setConfirming(null);
    setRates((r) => ({ ...r, [userId]: { typed, other } }));
  };

  const act = async (player: Referrer, approve: boolean) => {
    if (busy || !club) return;
    // An agent keeps the percentage they have; the database ignores this one.
    const percent = isAgent(player) ? DEFAULT_RATE : percentOf(rateOf(player.userId).typed);
    if (approve && percent === null) {
      setResult({ ok: false, text: 'Choose A Percentage From 1 To 70.' });
      return;
    }
    const key = `${approve ? 'approve' : 'decline'}:${player.userId}`;
    if (confirming !== key) {
      setConfirming(key);
      return;
    }
    setConfirming(null);
    setBusy(player.userId);
    setResult(null);
    const res = approve
      ? await approveReferralAgent(club, player.userId, Number(((percent ?? 0) / 100).toFixed(4)))
      : await reviewClubReferralAgentRequest(player.requestId ?? '', 'declined');
    setBusy(null);
    if (!res.success) {
      setResult({ ok: false, text: res.error || 'That Did Not Go Through. Try Again.' });
      return;
    }
    setResult({
      ok: true,
      text:
        'attachedPlayers' in res && approve
          ? isAgent(player)
            ? `${res.attachedPlayers ?? 0} Players Moved Under ${player.name}. Their Percentage Did Not Change.`
            : `${player.name} Is Now A ${percent}% Agent With ${res.attachedPlayers ?? 0} Players.`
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
              const chosen = rateOf(p.userId);
              const percent = percentOf(chosen.typed);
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
                            ? 'Asked To Be An Agent'
                            : 'Has Not Asked Yet'}
                      </small>
                    </span>
                  </div>
                  <ArenaReadings readings={readingsOf(p)} label={`${p.name} Referrals`} />
                  {!isAgent(p) && (
                    <>
                      <div
                        className="arena-switch arena-ops-keys agent-ref__rates"
                        role="group"
                        aria-label={`Percentage For ${p.name}`}
                      >
                        {RATES.map((rate) => (
                          <button
                            key={rate}
                            type="button"
                            disabled={busy !== null}
                            aria-pressed={!chosen.other && chosen.typed === String(rate)}
                            onClick={() => pick(p.userId, String(rate), false)}
                          >
                            {rate}%
                          </button>
                        ))}
                        <button
                          type="button"
                          disabled={busy !== null}
                          aria-pressed={chosen.other}
                          onClick={() => pick(p.userId, '', true)}
                        >
                          Other
                        </button>
                      </div>
                      {chosen.other && (
                        <input
                          className="arena-ops-well"
                          inputMode="decimal"
                          maxLength={5}
                          placeholder="1 To 70"
                          aria-label={`Other Percentage For ${p.name}`}
                          value={chosen.typed}
                          onChange={(e) => pick(p.userId, e.target.value, true)}
                        />
                      )}
                    </>
                  )}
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
                            : percent === null
                              ? 'Choose A Percentage'
                              : `${p.requestId ? 'Approve' : 'Make'} ${percent}% Agent`}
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
        {players.some((p) => !isAgent(p)) && (
          <p className="arena-ops-copy">
            An Agent Earns Commission Instead Of The 20% Referral Share And The 10 Chip Referral
            Reward. An Approval Can Be Undone For 24 Hours.
          </p>
        )}
      </section>

      {growth && club && (
        <AgentGrowthCases
          clubId={clubId}
          clubUuid={club}
          growth={growth}
          vipDollarSignups={promo?.vipDollarSignups ?? 0}
          onChanged={() => {
            onApproved?.();
            void load();
          }}
        />
      )}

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

      {!growth && promo && promo.decemberSignups > 0 && (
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
