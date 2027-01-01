/**
 * WHO TO FOLLOW UP WITH TODAY (Dan 2026-12-25)
 *
 * An agent's own promo players who could use a personal word, at most 20, most
 * useful first. Message opens the usual conversation with a suggestion the agent
 * can use, change or ignore. Nothing is sent from here, and a player messaged
 * today leaves the list until tomorrow.
 *
 * Shows nothing at all until the database has the list.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useVisibilityRefresh } from '../../hooks/useVisibilityRefresh';
import {
  readPromoFollowUps,
  type FollowUpKind,
  type FollowUpPlayer,
  type FollowUpRead,
} from '../../services/PromoFollowUpService';
import { resolveClubUUID } from '../../utils/clubIdResolver';
import { fmtChips } from '../../utils/format';
import { ArenaState } from '../ops/ArenaOps';
import { PlayerRows } from './AgentGrowthCases';
import './AgentReferralCases.css';

const day = (at: string) =>
  new Date(at).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'America/Chicago',
  });

const REASON: Record<FollowUpKind, (p: FollowUpPlayer) => string> = {
  expiring: (p) =>
    `${fmtChips(p.chips)} Promo Chips End ${p.expiresAt ? day(p.expiresAt) : 'This Week'}`,
  close: (p) =>
    `${fmtChips(p.fees)} More In Fees To Cash Out Their ${fmtChips(p.chips)} Free Chips`,
  out: () => 'Out Of Chips',
  low: (p) => `Very Low, ${fmtChips(p.chips)} Chips Left`,
  unplayed: (p) => `Got ${fmtChips(p.chips)} Promo Chips, Not Played Yet`,
  other: () => 'Could Use A Message From You',
};

/** No name and no figure: the draft travels in the page address. */
const DRAFT: Record<FollowUpKind, string> = {
  expiring:
    'Hi, some of your promo chips have an end date coming up. Your wallet shows when. Any questions, just ask me.',
  close:
    'Hi, you are close to being able to cash out your promo chips. Your wallet shows what is left. Any questions, just ask me.',
  out: 'Hi, how have your games been going? If you need anything from me, just reply here.',
  low: 'Hi, how have your games been going? If you need anything from me, just reply here.',
  unplayed:
    'Hi, your promo chips are in your wallet. Any questions about how they work, just ask me.',
  other: 'Hi, how have your games been going? If you need anything from me, just reply here.',
};

function detail(p: FollowUpPlayer) {
  return (
    <>
      <span className="agent-ref__reason">{REASON[p.kind](p)}</span>
      <span>{p.lastPlayedAt ? `Last Played ${day(p.lastPlayedAt)}` : 'Never Played Here'}</span>
      {p.lastAutoMessageAt !== undefined && (
        <span>
          {p.lastAutoMessageAt ? `Auto Message ${day(p.lastAutoMessageAt)}` : 'No Auto Message Yet'}
        </span>
      )}
    </>
  );
}

export function AgentFollowUpCase({ clubId }: { clubId: string }) {
  const [read, setRead] = useState<FollowUpRead>({ state: 'none' });
  const latest = useRef(0);

  const load = useCallback(async () => {
    const turn = ++latest.current;
    const id = await resolveClubUUID(clubId).catch(() => null);
    const next: FollowUpRead = id ? await readPromoFollowUps(id) : { state: 'none' };
    if (turn !== latest.current) return;
    // A failed re-read never blanks a list somebody is working through.
    setRead((now) => (next.state === 'error' && now.state === 'ready' ? now : next));
  }, [clubId]);

  useEffect(() => {
    setRead({ state: 'none' });
    void load();
    return () => {
      latest.current += 1;
    };
  }, [load]);
  // Back from the messenger: whoever was messaged is gone from the list.
  useVisibilityRefresh(() => void load());

  if (read.state === 'none') return null;
  return (
    <section className="arena-case arena-ops-case" aria-label="Follow Up Today">
      <h2 className="arena-section-title">
        Follow Up Today
        {read.state === 'ready' && read.total > 0 && (
          <small>
            {read.total > read.players.length
              ? `Top ${read.players.length} Of ${read.total}`
              : `${read.total} ${read.total === 1 ? 'Player' : 'Players'}`}
          </small>
        )}
      </h2>
      {read.state === 'error' ? (
        <ArenaState
          tone="error"
          title="Your List Could Not Be Read"
          actions={
            <button type="button" onClick={() => void load()}>
              Try Again
            </button>
          }
        />
      ) : read.players.length === 0 ? (
        <ArenaState
          tone="empty"
          title="Nobody Today"
          message="Promo Players Who Could Use A Message From You Show Here."
        />
      ) : (
        <PlayerRows
          players={read.players}
          detail={detail}
          draft={(p) => DRAFT[p.kind]}
          label="Follow Up Today"
        />
      )}
    </section>
  );
}

export default AgentFollowUpCase;
