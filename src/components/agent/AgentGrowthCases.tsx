/**
 * THE CLUB, GROWING (Dan 2026-12-24)
 *
 * What the owner could not see: which signups never verified and who invited
 * them, who is still owed chips and since when, how far December's signups got,
 * and what each newly approved agent has brought. An approval that was a
 * mis-tap goes back in one step for 24 hours.
 *
 * Same chrome as Ready For Agent: arena cases, meters, rows and keys only.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  undoReferralAgent,
  type ClubGrowthOverview,
  type GrowthPlayer,
} from '../../services/ClubReferralRakeService';
import { compactChips, timeAgo, cutFixed } from '../../utils/format';
import { ArenaReadings } from '../ops/ArenaOps';
import './AgentReferralCases.css';

const SHOWN = 5;

/** Title Case, like every other word on the page. */
const ago = (at: string) => timeAgo(at).replace('ago', 'Ago').replace('now', 'Now');

const messageHref = (userId: string, draft?: string) =>
  `/hub/messenger?recipientId=${encodeURIComponent(userId)}` +
  (draft ? `&suggest=${encodeURIComponent(draft)}` : '');

/** Named players, each one tap from a message, the rest behind one key. */
export function PlayerRows<T extends { userId: string; name: string }>({
  players,
  detail,
  label,
  draft,
}: {
  players: T[];
  detail: (player: T) => ReactNode;
  label: string;
  /** Waits in the composer for the sender to use, change or ignore. */
  draft?: (player: T) => string;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? players : players.slice(0, SHOWN);
  return (
    <>
      <ul className="arena-ops-rows arena-ops-rows--single" aria-label={label}>
        {shown.map((p) => (
          <li key={p.userId} className="arena-ledger-row agent-ref__line">
            <span className="agent-ref__name">
              <strong>{p.name}</strong>
              <small>{detail(p)}</small>
            </span>
            <span className="arena-switch arena-ops-keys">
              <a href={messageHref(p.userId, draft?.(p))} aria-label={`Message ${p.name}`}>
                Message
              </a>
            </span>
          </li>
        ))}
      </ul>
      {players.length > SHOWN && (
        <div className="arena-switch arena-ops-keys">
          <button type="button" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? 'Show Fewer' : `Show All ${players.length}`}
          </button>
        </div>
      )}
    </>
  );
}

function missing(p: GrowthPlayer): string {
  const what =
    !p.phoneVerified && !p.emailVerified
      ? 'Phone And Email'
      : p.phoneVerified
        ? 'Email'
        : 'Phone Number';
  return `Needs ${what}${p.invitedBy ? `, Invited By ${p.invitedBy}` : ''}`;
}

interface Props {
  clubId: string;
  clubUuid: string;
  growth: ClubGrowthOverview;
  vipDollarSignups: number;
  onChanged: () => void;
}

export function AgentGrowthCases({ clubId, clubUuid, growth, vipDollarSignups, onChanged }: Props) {
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  // A half-made decision does not wait on screen for the next stray tap.
  useEffect(() => {
    if (!confirming) return undefined;
    const timer = setTimeout(() => setConfirming(null), 6000);
    return () => clearTimeout(timer);
  }, [confirming]);

  const undo = async (userId: string, name: string) => {
    if (busy) return;
    if (confirming !== userId) {
      setConfirming(userId);
      return;
    }
    setConfirming(null);
    setBusy(true);
    const res = await undoReferralAgent(clubUuid, userId);
    setBusy(false);
    setResult({
      ok: res.success,
      text: res.success
        ? `${name}: ${res.movedBack} Players Moved Back To You.`
        : res.error || 'That Did Not Go Through. Try Again.',
    });
    if (res.success) onChanged();
  };

  const { funnel, owed, unverified, unverifiedCount, newAgents } = growth;

  return (
    <>
      {(newAgents.length > 0 || result) && (
        <section className="arena-case arena-ops-case" aria-label="New Agents">
          <h2 className="arena-section-title">
            New Agents<small>First 30 Days</small>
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
          <ul className="arena-ops-rows arena-ops-rows--single">
            {newAgents.map((a) => (
              <li key={a.userId} className="arena-ledger-row agent-ref__row">
                <span className="agent-ref__name">
                  <strong>{a.name}</strong>
                  <small data-asked="true">
                    {Number(cutFixed(a.commissionRate * 100, 2))}% Agent, Approved{' '}
                    {ago(a.approvedAt)}
                  </small>
                </span>
                <ArenaReadings
                  label={`${a.name} Results`}
                  readings={[
                    { id: 'players', label: 'Players', value: a.players },
                    {
                      id: 'active',
                      label: 'Active 7 Days',
                      value: a.activePlayers,
                      tone: a.activePlayers > 0 ? 'live' : 'danger',
                    },
                    { id: 'rake', label: 'Rake', value: compactChips(a.rake) },
                    { id: 'signups', label: 'New Signups', value: a.newSignups },
                  ]}
                />
                <div className="arena-switch arena-ops-keys">
                  <Link to={`/clubs/${clubId}/members/${a.userId}`}>Role And Percentage</Link>
                  <a href={messageHref(a.userId)}>Message</a>
                  {a.canUndo && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void undo(a.userId, a.name)}
                    >
                      {confirming === a.userId ? 'Tap Again To Undo' : 'Undo Approval'}
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {unverifiedCount > 0 && (
        <section className="arena-case arena-ops-case" aria-label="Not Verified Yet">
          <h2 className="arena-section-title">
            Not Verified Yet<small>{unverifiedCount} In 30 Days</small>
          </h2>
          <PlayerRows players={unverified} detail={missing} label="Not Verified Yet" />
        </section>
      )}

      {funnel.signedUp > 0 && (
        <section className="arena-case arena-ops-case" aria-label="December Signups">
          <h2 className="arena-section-title">
            December Signups<small>Dec 23 To 31</small>
          </h2>
          <ArenaReadings
            label="December Signups"
            readings={[
              { id: 'signed', label: 'Signed Up', value: funnel.signedUp },
              { id: 'phone', label: 'Phone Verified', value: funnel.verified },
              { id: 'paid', label: 'Free 25 Paid', value: funnel.paid },
              { id: 'played', label: 'Played', value: funnel.played, tone: 'live' },
              { id: 'back', label: 'Came Back', value: funnel.cameBack, sub: 'Played 2+ Days' },
              { id: 'vip', label: '1 USD VIP', value: vipDollarSignups },
            ]}
          />
          {owed.length > 0 && (
            <>
              <p className="arena-ops-copy">
                {owed.length} Still Owed 25 Chips. Each Is Paid The Next Time They Open The App.
              </p>
              <PlayerRows
                players={owed}
                detail={(p) => `Verified ${ago(p.since)}`}
                label="Still Owed 25 Chips"
              />
            </>
          )}
        </section>
      )}
    </>
  );
}

export default AgentGrowthCases;
