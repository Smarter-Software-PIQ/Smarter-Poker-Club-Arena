/**
 * YOUR GAME INVITES (2027-01-01)
 *
 * What an agent's own invites brought: how many went out in the last 30 days,
 * how many were opened, how many of those players joined the game they were
 * invited to, and the hands they played there. Player by player underneath,
 * best first, each one tap from a message.
 *
 * Shows nothing until there is an invite to report.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useVisibilityRefresh } from '../../hooks/useVisibilityRefresh';
import { readGameInviteResults, type GameInviteResults } from '../../services/TableInviteService';
import { ArenaReadings, ArenaState } from '../ops/ArenaOps';
import { PlayerRows } from './AgentGrowthCases';
import './AgentReferralCases.css';

const count = (n: number, one: string, many: string) =>
  `${n.toLocaleString()} ${n === 1 ? one : many}`;

export function GameInviteResultsCase({ clubId }: { clubId: string }) {
  const [results, setResults] = useState<GameInviteResults | null>(null);
  const [failed, setFailed] = useState(false);
  const latest = useRef(0);

  const load = useCallback(async () => {
    const turn = ++latest.current;
    try {
      const next = await readGameInviteResults(clubId);
      if (turn !== latest.current) return;
      setResults(next);
      setFailed(false);
    } catch {
      // Reported by the reader. Figures already on screen stay on screen.
      if (turn === latest.current) setFailed(true);
    }
  }, [clubId]);

  useEffect(() => {
    setResults(null);
    setFailed(false);
    void load();
    return () => {
      latest.current += 1;
    };
  }, [load]);
  useVisibilityRefresh(() => void load());

  if (!results && !failed) return null;
  if (results?.sent === 0) return null;
  return (
    <section className="arena-case arena-ops-case" aria-label="Your Game Invites">
      <h2 className="arena-section-title">
        Your Game Invites<small>Last {results?.days ?? 30} Days</small>
      </h2>
      {!results ? (
        <ArenaState
          tone="error"
          title="Your Invites Could Not Be Read"
          actions={
            <button type="button" onClick={() => void load()}>
              Try Again
            </button>
          }
        />
      ) : (
        <>
          <ArenaReadings
            label="Your Game Invites"
            readings={[
              { id: 'sent', label: 'Sent', value: results.sent.toLocaleString() },
              { id: 'seen', label: 'Opened', value: results.seen.toLocaleString() },
              { id: 'joined', label: 'Joined', value: results.joined.toLocaleString() },
              { id: 'hands', label: 'Hands Played', value: results.hands.toLocaleString() },
            ]}
          />
          <PlayerRows
            players={results.players}
            label="Players You Invited"
            detail={(p) =>
              p.joined > 0
                ? `Joined ${p.joined.toLocaleString()} Of ${count(p.sent, 'Invite', 'Invites')}, ${count(p.hands, 'Hand', 'Hands')} Played`
                : p.seen > 0
                  ? `Opened ${p.seen.toLocaleString()} Of ${count(p.sent, 'Invite', 'Invites')}, Not Joined Yet`
                  : `${count(p.sent, 'Invite', 'Invites')} Not Opened Yet`
            }
          />
        </>
      )}
    </section>
  );
}

export default GameInviteResultsCase;
