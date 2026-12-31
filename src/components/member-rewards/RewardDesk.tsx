import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { assetRoot, dateCopy, readCatalog, type Award } from './memberRewards';
import { rewardCall, type Switches } from './rewardCalls';
import './RewardEvents.css';
import './RewardDesk.css';

type Kind = 'calendar' | 'chests' | 'missions';
type Plan = {
  id: string;
  kind: Kind;
  starts: string;
  content: { items?: string[]; off?: string[] };
  note: string;
  published: boolean;
  begun: boolean;
  mine: boolean;
};
type Desk = {
  today: string;
  switches: Switches;
  calendar: { item: string; free: number; vip: number }[];
  chests: string[];
  missions: Record<string, boolean>;
  items: { id: string; label: string; kind: string }[];
  plans: Plan[];
};
type Report = {
  funnel: {
    day: string;
    visited: number;
    members: number;
    opened: number;
    claimed: number;
    missions: number;
  }[];
  groups: {
    group: string;
    dates: number;
    last: string;
    names: string[];
    review: { outcome: string; note: string; at: string; current: boolean } | null;
  }[];
};
const pieces: [keyof Switches, string, string][] = [
  ['extras', 'Bonus Items', 'Off: Check-Ins Give A Plain Stamp Instead Of A Table Prize.'],
  ['chests', 'Chests', 'Off: Earned Chests Wait And Open Again Later.'],
  ['missions', 'Daily Missions', 'Off: New Steps Stop. Finished Missions Still Pay.'],
  ['club_goals', 'Club Goals', 'Off: No New Weekly Goals. Reached Goals Still Give Their Crest.'],
  ['reminders', 'Push Reminders', 'Off: Nothing Is Sent. Players Keep Their Chosen Hours.'],
];
const kindNames: Record<Kind, string> = {
  calendar: '30-Day Calendar',
  chests: 'Chest Set',
  missions: 'Personal Missions',
};
const missionNames: Record<string, string> = {
  hand: 'Review Your Own Hand',
  stats: 'Read Your Own Statistics',
  club: 'Know Your Club Results',
  focus: 'Drill For A Measured Weakness',
};
const dayAfter = (date: string) => {
  const next = new Date(date + 'T12:00:00Z');
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
};

function Preview({ plan, desk, art }: { plan: Plan; desk: Desk; art: Award[] }) {
  const label = (id: string) => desk.items.find((i) => i.id === id)?.label ?? id;
  if (plan.kind === 'missions')
    return (
      <p>
        {plan.content.off?.length
          ? 'Off: ' + plan.content.off.map((k) => missionNames[k] ?? k).join(', ')
          : 'Every Personal Mission Is On'}
      </p>
    );
  const now = plan.kind === 'calendar' ? desk.calendar.map((c) => c.item) : desk.chests;
  return (
    <div className="reward-plan">
      {(plan.content.items ?? []).map((id, i) => {
        const changed = plan.kind === 'calendar' ? now[i] !== id : !now.includes(id);
        const file = art.find((a) => a.id === id)?.art;
        const pay = plan.kind === 'calendar' ? desk.calendar[i] : undefined;
        return (
          <div key={id} data-changed={changed || undefined}>
            <b>{plan.kind === 'calendar' ? 'Day ' + (i + 1) : 'Piece ' + (i + 1)}</b>
            {file && <img src={assetRoot + file + '.webp'} alt="" loading="lazy" />}
            <span>{label(id)}</span>
            {pay && (
              <small>
                {pay.free} / {pay.vip} Diamonds
              </small>
            )}
            {changed && <em>{plan.kind === 'calendar' ? 'Was ' + label(now[i]) : 'New'}</em>}
          </div>
        );
      })}
    </div>
  );
}
type Run = (action: string, input: Record<string, unknown>, done: string) => Promise<boolean>;
function Editor({ desk, art, run, busy }: { desk: Desk; art: Award[]; run: Run; busy: boolean }) {
  const [kind, setKind] = useState<Kind>('calendar');
  const [items, setItems] = useState(() => desk.calendar.map((c) => c.item));
  const [off, setOff] = useState<string[]>([]);
  function choose(next: Kind) {
    setKind(next);
    setItems(next === 'calendar' ? desk.calendar.map((c) => c.item) : desk.chests);
    setOff(Object.keys(desk.missions).filter((k) => !desk.missions[k]));
  }
  const pool = desk.items.filter((i) =>
    kind === 'calendar'
      ? i.kind !== 'Monthly Cosmetic'
      : i.kind === 'Permanent Cosmetic' || i.kind === 'Monthly Cosmetic'
  );
  const content = kind === 'missions' ? { off } : { items };
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form));
    if (
      await run(
        'propose',
        { kind, content, starts: values.starts, note: values.note },
        'Draft Saved. Review It Below, Then Publish.'
      )
    )
      form.reset();
  }
  return (
    <details>
      <summary>Plan A Change</summary>
      <p>
        Choose Items And A Start Date. Diamond Amounts And Limits Are Not Part Of A Plan, And
        Rewards Already Given Never Change.
      </p>
      <form onSubmit={(e) => void submit(e)}>
        <label>
          What To Change
          <select value={kind} onChange={(e) => choose(e.target.value as Kind)}>
            {Object.entries(kindNames).map(([k, name]) => (
              <option key={k} value={k}>
                {name}
              </option>
            ))}
          </select>
        </label>
        {kind === 'missions' ? (
          Object.keys(desk.missions).map((k) => (
            <label key={k} className="reward-check">
              <input
                type="checkbox"
                checked={!off.includes(k)}
                onChange={(e) =>
                  setOff((was) => (e.target.checked ? was.filter((x) => x !== k) : [...was, k]))
                }
              />
              {missionNames[k] ?? k}
            </label>
          ))
        ) : (
          <div className="reward-ops-fields">
            {items.map((id, i) =>
              kind === 'calendar' && i === 29 ? null : (
                <label key={i}>
                  {kind === 'calendar' ? 'Day ' + (i + 1) : 'Piece ' + (i + 1)}
                  <select
                    value={id}
                    onChange={(e) =>
                      setItems((was) => was.map((x, n) => (n === i ? e.target.value : x)))
                    }
                  >
                    {pool.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                        {p.id !== id && items.includes(p.id) ? ' (Already Used)' : ''}
                      </option>
                    ))}
                  </select>
                </label>
              )
            )}
          </div>
        )}
        <label>
          First Reward Date
          <input type="date" name="starts" min={dayAfter(desk.today)} required />
        </label>
        <label>
          Why
          <input name="note" required minLength={3} maxLength={200} />
        </label>
        <details>
          <summary>Preview</summary>
          <Preview
            desk={desk}
            art={art}
            plan={{
              id: '',
              kind,
              content,
              starts: '',
              note: '',
              published: false,
              begun: false,
              mine: true,
            }}
          />
        </details>
        <button type="submit" disabled={busy}>
          Save Draft
        </button>
      </form>
    </details>
  );
}
/** Staff controls for the daily rewards. The server checks every rule again. */
export function RewardDesk() {
  const [desk, setDesk] = useState<Desk>();
  const [report, setReport] = useState<Report>();
  const [art, setArt] = useState<Award[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const locked = useRef(false);
  const alive = useRef(true);
  const refresh = useCallback(async () => {
    const [a, b, c] = await Promise.allSettled([
      rewardCall<Desk>('sp_reward_desk_v1'),
      rewardCall<Report>('sp_reward_report_v1'),
      readCatalog(),
    ]);
    if (!alive.current) return;
    if (a.status === 'fulfilled') setDesk(a.value);
    if (b.status === 'fulfilled') setReport(b.value);
    if (c.status === 'fulfilled') setArt(c.value.index);
    if (a.status === 'rejected' || b.status === 'rejected')
      setNotice('Some Reward Figures Could Not Be Confirmed. Refresh To Try Again.');
  }, []);
  useEffect(() => {
    alive.current = true;
    void refresh();
    return () => {
      alive.current = false;
    };
  }, [refresh]);
  async function act(work: () => Promise<void>, done: string) {
    if (locked.current) return false;
    locked.current = true;
    setBusy(true);
    setNotice('');
    try {
      await work();
      setNotice(done);
      return true;
    } catch (cause) {
      setNotice((cause as Error).message);
      return false;
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  const run: Run = (action, input, done) =>
    act(async () => setDesk(await rewardCall<Desk>('sp_reward_desk_v1', action, input)), done);
  function review(event: FormEvent<HTMLFormElement>, group: string) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    void act(
      async () =>
        setReport(await rewardCall<Report>('sp_reward_report_v1', 'review', { group, ...values })),
      'Review Recorded.'
    );
  }
  const waiting = report?.groups.filter((g) => !g.review?.current).length ?? 0;
  return (
    <section className="reward-ops" aria-label="Reward Controls">
      <div className="reward-ops-heading">
        <h3>Reward Controls</h3>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setNotice('');
            void refresh();
          }}
        >
          Refresh
        </button>
      </div>
      <span role="status">{notice}</span>
      {desk && (
        <>
          <article>
            <strong>On And Off</strong>
            <p>None Of These Can Stop A Check-In Or Its Diamonds.</p>
            {pieces.map(([piece, name, about]) => (
              <label key={piece} className="reward-check">
                <input
                  type="checkbox"
                  checked={desk.switches[piece]}
                  disabled={busy}
                  onChange={(e) =>
                    void run(
                      'switch',
                      { piece, on: e.target.checked },
                      name + (e.target.checked ? ' Is On.' : ' Is Off.')
                    )
                  }
                />
                <span>
                  {name}
                  <small>{about}</small>
                </span>
              </label>
            ))}
          </article>
          <Editor key={desk.today} desk={desk} art={art} run={run} busy={busy} />
          {desk.plans.map((p) => (
            <article key={p.id}>
              <strong>
                {kindNames[p.kind]} · From {dateCopy(p.starts)}
              </strong>
              <small>{p.begun ? 'In Use' : p.published ? 'Published' : 'Draft'}</small>
              <p>{p.note}</p>
              <details>
                <summary>Preview</summary>
                <Preview plan={p} desk={desk} art={art} />
              </details>
              {!p.begun && (
                <div className="reward-ops-fields">
                  {!p.published && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void run('publish', { id: p.id }, 'Published.')}
                    >
                      Publish
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void run('withdraw', { id: p.id }, 'Withdrawn.')}
                  >
                    Withdraw
                  </button>
                </div>
              )}
            </article>
          ))}
        </>
      )}
      {report && (
        <>
          <article>
            <strong>From Visit To Missions</strong>
            <p>Members Are Active Club Members Who Came That Day. Test Accounts Are Left Out.</p>
            <div className="reward-table">
              <table>
                <thead>
                  <tr>
                    {['Date', 'Visited', 'Members', 'Opened', 'Claimed', 'Missions'].map((h) => (
                      <th key={h} scope="col">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {report.funnel.map((f) => (
                    <tr key={f.day}>
                      <th scope="row">{dateCopy(f.day).replace(/^(\w{3})\w*/, '$1')}</th>
                      <td>{f.visited}</td>
                      <td>{f.members}</td>
                      <td>{f.opened}</td>
                      <td>
                        {f.claimed}
                        {f.members > 0 && ' · ' + Math.round((100 * f.claimed) / f.members) + '%'}
                      </td>
                      <td>{f.missions}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </article>
          <details>
            <summary>Claims From One Device · {waiting} To Review</summary>
            <p>
              Families And Shared Computers Look Like This Too. This List Changes Nothing For Any
              Player.
            </p>
            {report.groups.map((g) => (
              <article key={g.group}>
                <strong>{g.names.join(', ')}</strong>
                <p>
                  Claimed Together On {g.dates} Dates · Last {dateCopy(g.last)}
                </p>
                {g.review && (
                  <p>
                    {g.review.outcome === 'fine' ? 'Looks Fine' : 'Keep Watching'} · {g.review.note}
                    {!g.review.current && ' · Accounts Changed Since This Review'}
                  </p>
                )}
                {!g.review?.current && (
                  <form onSubmit={(e) => review(e, g.group)}>
                    <label>
                      Result
                      <select name="outcome">
                        <option value="fine">Looks Fine</option>
                        <option value="watch">Keep Watching</option>
                      </select>
                    </label>
                    <label>
                      Note
                      <input name="note" required minLength={3} maxLength={300} />
                    </label>
                    <button type="submit" disabled={busy}>
                      Record Review
                    </button>
                  </form>
                )}
              </article>
            ))}
            {!report.groups.length && <p>No Groups In The Last 30 Days.</p>}
          </details>
        </>
      )}
    </section>
  );
}
