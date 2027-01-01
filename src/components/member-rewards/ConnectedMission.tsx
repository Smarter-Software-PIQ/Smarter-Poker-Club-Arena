/** @jsxImportSource ../../lib/rewardText */
import { useState } from 'react';
import { publicOrigin } from '../../lib/appBase';
import '../ops/ArenaOps.css';
import {
  allDrills,
  categories,
  dailyDrills,
  missionTarget,
  pickedDrill,
  trivia,
  type ConnectedTask,
} from './missionDrills';
import type { PracticeTask } from './memberRewards';

function savedFocus(key: string) {
  try {
    const focus = localStorage.getItem(key);
    return categories.find(([id]) => id === focus)?.[0] ?? 'mix';
  } catch {
    return 'mix';
  }
}

export function ConnectedMission({
  member,
  date,
  task,
  busy,
  refresh,
  apply,
}: {
  member: string;
  date: string;
  task: PracticeTask & ConnectedTask;
  busy: boolean;
  refresh?: () => void;
  apply: (proof: string) => void;
}) {
  const storage = 'arena:mission-focus:' + member;
  const [focus, setFocus] = useState<string>(() => savedFocus(storage));
  const [selected, select] = useState('');
  const [temporary, setTemporary] = useState(false);
  if (!task.connected || task.step !== 0) return null;
  const evidence = task.connected;
  const games = dailyDrills(member, date, focus);
  const score = (id: string) => evidence[id]?.score ?? 0;
  const ready = allDrills.find(({ id }) => score(id) === missionTarget(id));
  // A measured weakness leads the daily mix. A player's own focus or choice always wins.
  const picked = focus === 'mix' ? pickedDrill(task.focus) : null;
  const active =
    games.find(({ id }) => id === selected) ??
    games.find(({ id }) => score(id) > 0) ??
    picked?.drill ??
    games[0];
  if (!active) return null;
  const path = active === trivia ? '/hub/trivia' : '/hub/training/play/' + active.id;
  const completed = score(active.id) === missionTarget(active.id) ? active : ready;
  return (
    <section className="arena-case" aria-label="Connected Mission">
      <h2 className="arena-section-title">
        Mission 3 Alternative<small>Optional</small>
      </h2>
      <p>
        Choose A Drill Instead Of Mission 3. It Counts Toward The Seal And Bonus Item. Complete
        Missions 1 And 2 For Eligible Diamonds.
      </p>
      {completed && (
        <div className="arena-switch">
          <button
            type="button"
            className="active"
            disabled={busy}
            onClick={() => apply('linked:' + task.activity + ':' + completed.id)}
          >
            Use Verified Result · {completed.title}
          </button>
        </div>
      )}
      <label>
        My Focus
        <select
          className="arena-ops-well"
          aria-label="My Focus"
          value={focus}
          disabled={busy}
          onChange={(event) => {
            const next = event.target.value;
            setFocus(next);
            select('');
            try {
              localStorage.setItem(storage, next);
              setTemporary(false);
            } catch {
              setTemporary(true);
            }
          }}
        >
          {categories.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {temporary && <small role="status">Preference Available For This Visit Only</small>}
      <label>
        {focus === 'mix' ? 'Daily Pick Or Choose A Drill' : 'Choose A Drill'}
        <select
          className="arena-ops-well"
          value={active.id}
          disabled={busy}
          onChange={(event) => select(event.target.value)}
        >
          {games.map(({ id, title }) => (
            <option key={id} value={id}>
              {title}
            </option>
          ))}
        </select>
      </label>
      <p>{active.focus}</p>
      {picked && active.id === picked.drill.id && (
        <p>
          <b>Picked For You.</b> {picked.reason}
        </p>
      )}
      {active !== trivia && (
        <p>Choose Level 1 And Play 3 Scored Hands In One Campaign Today. Any Score Counts.</p>
      )}
      <div role="status">
        {score(active.id)} / {missionTarget(active.id)} Verified ·{' '}
        {active === trivia ? '1 Session' : 'About 3 Min'}
      </div>
      <div className="arena-switch">
        <a
          className="active"
          href={publicOrigin() + path}
          target="_blank"
          rel="noopener noreferrer"
        >
          {active === trivia ? 'Open Trivia' : 'Open Training'}
        </a>
        {refresh && (
          <button type="button" disabled={busy} onClick={refresh}>
            Check Progress
          </button>
        )}
      </div>
      <small>
        Return Here Before Reset To Use Your Result. If A Drill Is Unavailable, Choose Another Or
        Finish Mission 3 Here For Free.
      </small>
    </section>
  );
}
