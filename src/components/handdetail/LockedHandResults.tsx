/**
 * An old hand whose action log the server withheld (migration 20261223152459).
 *
 * Everything needed to check the money or dispute the hand is here and always free: the
 * boards, every pot, the rake and jackpot fee, and what each seat put in and netted. The
 * showdown below it is drawn as on any hand. Flagging the hand opens the whole log.
 */
import CardImage from '../table/CardImage';
import MemberLock from '../vip/MemberLock';
import type { ReplayModel } from '../../utils/handReplay';
import { playerDisplayName } from '../../utils/playerDisplayName';
import { moneyForHand } from '../../utils/handFormat';
import './HandDetailView.css';
import './LockedHandResults.css';

export default function LockedHandResults({
  model,
  isYou,
}: {
  model: ReplayModel;
  isYou: (userId: string, name: string) => boolean;
}) {
  const money = moneyForHand(model);
  return (
    <>
      <section className="hdv__street" aria-label="Hand Results">
        {model.boards.map((board, run) =>
          board.length > 0 ? (
            <div className="hdv__street-run" key={run}>
              <span className="hdv__street-run-label">
                {model.boards.length > 1 ? `Run ${run + 1}` : 'Board'}
              </span>
              <span className="hdv__street-board">
                {board.map((card, i) => (
                  <CardImage key={i} card={card} size="xs" />
                ))}
              </span>
            </div>
          ) : null
        )}
        <table className="hdv-locked">
          <thead>
            <tr>
              <th scope="col">Player</th>
              <th scope="col">Put In</th>
              <th scope="col">Net</th>
            </tr>
          </thead>
          <tbody>
            {model.players.map((p) => (
              <tr key={p.userId || p.seat} data-you={isYou(p.userId, p.username) || undefined}>
                <th scope="row">
                  {p.position ? `${p.position} ` : ''}
                  {playerDisplayName(p)}
                </th>
                <td>{money(p.invested)}</td>
                <td data-loss={p.net < 0 || undefined}>
                  {p.net > 0 ? '+' : ''}
                  {money(p.net)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="hdv__potline">
          <span>Pot</span>
          <span>{model.pots.map((p) => `${p.label}(${money(p.amount)})`).join('  ')}</span>
        </div>
        {model.rake > 0 && (
          <div className="hdv__potline">
            <span>Rake</span>
            <span>{money(model.rake)}</span>
          </div>
        )}
        {model.bbjFee > 0 && (
          <div className="hdv__potline">
            <span>Jackpot Fee</span>
            <span>{money(model.bbjFee)}</span>
          </div>
        )}
      </section>
      <MemberLock
        title="Full Hand History"
        free="Results Are Always Free. If Something Looks Wrong, Flag This Hand And It Opens In Full."
      >
        Every Action, Replay And Export Of Hands Older Than 7 Days Comes With VIP.
      </MemberLock>
    </>
  );
}
