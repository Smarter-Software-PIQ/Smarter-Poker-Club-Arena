import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  unionBoardsService,
  type UnionNewPlayerRow,
  type UnionPointsRow,
  type UnionWeeklyPlayRow,
} from '../../services/unionBoardsService';
import { getAvatarWithFallback, handleAvatarImageError } from '../../utils/avatarGenerator';
import { reportError } from '../../utils/errorReporter';
import { chicagoBoundary, chicagoTurnover } from '../../utils/chicagoBoundary';
import { enumToTitleCase } from '../../utils/titleCase';
import './UnionBoards.css';

type BoardKey = 'points' | 'new' | 'play';
type Round = 'this-week' | 'last-week' | 'this-month';

const ROUNDS: { key: Round; label: string; period: 'weekly' | 'monthly'; offset: 0 | -1 }[] = [
  { key: 'this-week', label: 'This Week', period: 'weekly', offset: 0 },
  { key: 'last-week', label: 'Last Week', period: 'weekly', offset: -1 },
  { key: 'this-month', label: 'This Month', period: 'monthly', offset: 0 },
];

const figure = (value: number) => value.toLocaleString('en-US');
/** Mean per finished week, so a week still being played never drags the figure down. */
export function playBeforeAndAfter(rows: UnionWeeklyPlayRow[]) {
  const clubs = new Map<string, { name: string; rows: UnionWeeklyPlayRow[] }>();
  for (const row of rows) {
    const club = clubs.get(row.club_id) ?? { name: row.club_name, rows: [] };
    club.rows.push(row);
    clubs.set(row.club_id, club);
  }
  const mean = (list: UnionWeeklyPlayRow[], key: 'hands' | 'active_players') =>
    list.length ? Math.round(list.reduce((sum, row) => sum + row[key], 0) / list.length) : null;
  return [...clubs.entries()].map(([id, club]) => {
    const closed = club.rows.filter((row) => !row.is_current);
    // Compare the four weeks before the prizes with every finished week since.
    const before = closed
      .filter((row) => !row.since_prizes)
      .sort((a, b) => b.week_start.localeCompare(a.week_start))
      .slice(0, 4);
    const after = closed.filter((row) => row.since_prizes);
    const now = club.rows.find((row) => row.is_current) ?? null;
    return {
      id,
      name: club.name,
      playersBefore: mean(before, 'active_players'),
      playersAfter: mean(after, 'active_players'),
      handsBefore: mean(before, 'hands'),
      handsAfter: mean(after, 'hands'),
      now,
    };
  });
}

function PlayerCell({
  row,
}: {
  row: { user_id: string; display_name: string; avatar_url: string | null; is_me: boolean };
}) {
  return (
    <span className="ub-player">
      <img
        src={getAvatarWithFallback(row.avatar_url, row.user_id, row.display_name, 28)}
        alt=""
        width={28}
        height={28}
        loading="lazy"
        onError={handleAvatarImageError}
      />
      <span className="ub-name">{row.is_me ? `${row.display_name} (You)` : row.display_name}</span>
    </span>
  );
}

/**
 * The Midway Union's unpaid boards, closed until asked for: tournament points,
 * players in their first 30 days and, for union managers, weekly play before
 * and after the prizes. Prizes are paid on the main board only.
 */
export function UnionBoards({ unionId, canManage }: { unionId: string; canManage: boolean }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState<BoardKey | null>(null);
  const [round, setRound] = useState<Round>('this-week');
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{
    key: string;
    rows: unknown[] | null;
    failed: boolean;
  }>({ key: '', rows: null, failed: false });

  const board = open === 'play' && !canManage ? null : open;
  const key = board ? `${unionId}:${board}:${board === 'points' ? round : ''}:${attempt}` : '';

  useEffect(() => {
    if (!board) return undefined;
    let live = true;
    setState({ key, rows: null, failed: false });
    const choice = ROUNDS.find((item) => item.key === round) ?? ROUNDS[0];
    const request: Promise<unknown[]> =
      board === 'points'
        ? unionBoardsService.points(unionId, choice.period, choice.offset)
        : board === 'new'
          ? unionBoardsService.newPlayers(unionId)
          : unionBoardsService.weeklyPlay(unionId);
    request
      .then((rows) => live && setState({ key, rows, failed: false }))
      .catch((error) => {
        reportError(error, `UnionBoards.${board}`);
        if (live) setState({ key, rows: null, failed: true });
      });
    return () => {
      live = false;
    };
  }, [board, key, round, unionId]);

  const rows = state.key === key ? state.rows : null;
  const play = useMemo(
    () => (board === 'play' && rows ? playBeforeAndAfter(rows as UnionWeeklyPlayRow[]) : []),
    [board, rows]
  );
  const points = (board === 'points' && rows ? rows : []) as UnionPointsRow[];
  const newcomers = (board === 'new' && rows ? rows : []) as UnionNewPlayerRow[];
  const tabs: { key: BoardKey; label: string }[] = [
    { key: 'points', label: 'Tournament Points' },
    { key: 'new', label: 'New Players' },
    ...(canManage ? [{ key: 'play' as const, label: 'Weekly Play' }] : []),
  ];

  const profile = (id: string) => () => navigate(`/profile/${id}`);

  return (
    <section className="ub-boards" aria-label="More Union Boards">
      <div className="ub-tabs">
        {tabs.map((tab) => (
          <button
            key={tab.key}
            type="button"
            className="lb-metallic-btn vip-control"
            aria-expanded={board === tab.key}
            onClick={() => setOpen((current) => (current === tab.key ? null : tab.key))}
          >
            {tab.label}
          </button>
        ))}
      </div>
      {board && (
        <div className="ub-panel lb-metallic-panel vip-panel">
          {board === 'points' && (
            <>
              <h2>Tournament Points</h2>
              <p>
                Finish In The Top Quarter Of Any Union Tournament With 3 Or More Players. Points =
                10 × √(Players ÷ Finishing Place) × Buy-In Factor
              </p>
              <p>
                Buy-In Factor: Under 2 Chips ×1, Under 10 ×1.5, Under 50 ×2, 50 And Over ×3.
                Satellites Do Not Score.
              </p>
              <div className="ub-tabs" role="group" aria-label="Points Round">
                {ROUNDS.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    className="ub-round vip-control"
                    aria-pressed={round === item.key}
                    onClick={() => setRound(item.key)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              {points[0] && (
                <p>
                  {`${chicagoBoundary(new Date(points[0].round_start))} To ${chicagoBoundary(new Date(points[0].round_end))}, Chicago Time.`}
                </p>
              )}
            </>
          )}
          {board === 'new' && (
            <>
              <h2>New Players</h2>
              <p>
                Players In Their First 30 Days In The Union, Ranked By Hands Dealt Since They
                Joined.
              </p>
            </>
          )}
          {board === 'play' && (
            <>
              <h2>Weekly Play Before And After Prizes</h2>
              <p>
                {`Weekly Averages For Active Players And The Hands They Were Dealt, Comparing The Four Weeks Before The Union Prizes With Every Finished Week Since. Weeks Turn Over Saturday At ${chicagoTurnover()} Chicago Time.`}
              </p>
            </>
          )}

          {state.failed ? (
            <div role="alert">
              <p>This Board Could Not Be Loaded.</p>
              <button
                type="button"
                className="lb-metallic-btn vip-control"
                onClick={() => setAttempt((value) => value + 1)}
              >
                Retry
              </button>
            </div>
          ) : !rows ? (
            <p role="status">Loading...</p>
          ) : rows.length === 0 ? (
            <p>
              {board === 'points'
                ? 'No Points Have Been Scored In This Round Yet.'
                : board === 'new'
                  ? 'No New Players Have Been Dealt A Hand Yet.'
                  : 'No Clubs To Show.'}
            </p>
          ) : board === 'play' ? (
            <div className="ub-scroll">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Club</th>
                    <th scope="col">Players Before</th>
                    <th scope="col">Players After</th>
                    <th scope="col">Hands Before</th>
                    <th scope="col">Hands After</th>
                    <th scope="col">This Week</th>
                  </tr>
                </thead>
                <tbody>
                  {play.map((club) => (
                    <tr key={club.id}>
                      <th scope="row">{enumToTitleCase(club.name)}</th>
                      <td>{club.playersBefore == null ? '-' : figure(club.playersBefore)}</td>
                      <td>{club.playersAfter == null ? 'Not Yet' : figure(club.playersAfter)}</td>
                      <td>{club.handsBefore == null ? '-' : figure(club.handsBefore)}</td>
                      <td>{club.handsAfter == null ? 'Not Yet' : figure(club.handsAfter)}</td>
                      <td>
                        {club.now
                          ? `${figure(club.now.active_players)} Players, ${figure(club.now.hands)} Hands`
                          : '-'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <ol className="ub-list">
              {board === 'points'
                ? points.map((row) => (
                    <li key={row.user_id} className={row.is_me ? 'is-me' : undefined}>
                      <button
                        type="button"
                        className="ub-row vip-control"
                        onClick={profile(row.user_id)}
                      >
                        <span className="ub-rank">{row.rank ?? '-'}</span>
                        <PlayerCell row={row} />
                        <span className="ub-note">
                          {`${figure(row.wins)} ${row.wins === 1 ? 'Win' : 'Wins'}, ${figure(row.scoring_finishes)} Scoring`}
                        </span>
                        <strong>{figure(row.points)}</strong>
                      </button>
                    </li>
                  ))
                : newcomers.map((row) => (
                    <li key={row.user_id} className={row.is_me ? 'is-me' : undefined}>
                      <button
                        type="button"
                        className="ub-row vip-control"
                        onClick={profile(row.user_id)}
                      >
                        <span className="ub-rank">{row.rank ?? '-'}</span>
                        <PlayerCell row={row} />
                        <span className="ub-note">
                          {`${row.days_left} ${row.days_left === 1 ? 'Day' : 'Days'} Left`}
                        </span>
                        <strong>{`${figure(row.hands)} Hands`}</strong>
                      </button>
                    </li>
                  ))}
            </ol>
          )}
          {board !== 'play' && <p>No Prizes Are Paid On This Board.</p>}
        </div>
      )}
    </section>
  );
}
