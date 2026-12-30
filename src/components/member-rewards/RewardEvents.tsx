import { useEffect, useState, useRef, type FormEvent } from 'react';
import { resolveClubUUIDStrict } from '../../utils/clubIdResolver';
import { supabase } from '../../lib/supabase';
import type { Lane } from './memberRewards';
import './RewardEvents.css';

type Drop = {
  id: string;
  revision: number;
  brand: string | null;
  title: string;
  label: string;
  lane: Lane;
  goal: number;
  starts: string;
  ends: string;
  issued: number;
  budget: number;
  progress: number;
  active: boolean;
  available: boolean;
  claimed: boolean;
};
type Ticket = {
  id: string;
  lane: Lane;
  reward_date: string;
  resolution: string | null;
  reason: string;
  user_id: string;
  wallet: number;
  journal: number;
  diamonds: number;
  items: string[];
  funding_reason: string | null;
};
type Terms = {
  version: number;
  free: number;
  vip: number;
  freeLimit: number;
  vipLimit: number;
  mission: number;
  missionVip: number;
};
type Board = {
  today: string;
  manage: boolean;
  scope: string | null;
  catalog: { id: string; label: string }[] | null;
  events: Drop[];
  cases: Ticket[];
  totals?: {
    lane: string;
    members: number;
    claims: number;
    paid: number;
    unavailable: number;
    capped: number;
  }[];
  terms?: Terms | null;
  audit?: {
    subject: string;
    actor: string;
    title: string | null;
    action: string;
    happened_at: string;
    resolution: string | null;
  }[];
};
type Input = Record<string, unknown>;
type Player = {
  member: string;
  clubId?: string | null;
  onChange: () => void;
  progressKey?: string | number;
};

async function request<T>(member: string | undefined, action: string, input: Input) {
  const {
    data: { session },
    error: authError,
  } = await supabase.auth.getSession();
  if (authError || !session || (member !== undefined && member !== session.user.id))
    throw new Error('Sign in again');
  // Route parameters may be club codes or slugs. A failed lookup must never become a global proposal.
  const payload =
    typeof input.club === 'string'
      ? { ...input, club: await resolveClubUUIDStrict(input.club) }
      : input;
  const { data, error } = await supabase
    .rpc('sp_reward_events_v1', { p_action: action, p_input: payload })
    .setHeader('Authorization', 'Bearer ' + session.access_token);
  if (error || !data) throw new Error('Request unavailable');
  return data as T;
}
function fields(event: FormEvent<HTMLFormElement>) {
  event.preventDefault();
  return Object.fromEntries(new FormData(event.currentTarget));
}
export function RewardIssue({ member, lane, date }: { member: string; lane: Lane; date: string }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [sent, setSent] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    const values = fields(event);
    if (busy) return;
    setBusy(true);
    try {
      const ticket = await request<{ id: string; resolution: string | null }>(member, 'report', {
        lane,
        date,
        ...values,
      });
      setMessage(ticket.resolution || 'Report recorded · ' + ticket.id.slice(0, 8));
      setSent(true);
    } catch {
      setMessage('Unable to confirm this report. Retry with the same receipt.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="reward-ops">
      <summary>Report a problem</summary>
      {!sent && (
        <form onSubmit={submit}>
          <label>
            What happened on {date}?
            <textarea name="reason" minLength={5} maxLength={300} required />
          </label>
          <button disabled={busy} type="submit">
            Send to support
          </button>
        </form>
      )}
      <span role="status">{message}</span>
    </details>
  );
}
export function projection(terms: Terms, free: number, vip: number) {
  if (![free, vip].every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 1000000)) return null;
  return terms.free * free + terms.vip * vip;
}
function Simulator({ terms }: { terms: Terms }) {
  const [free, setFree] = useState(100);
  const [vip, setVip] = useState(0);
  const cost = projection(terms, free, vip);
  return (
    <details>
      <summary>30-day issuance simulator</summary>
      <p>
        Terms v{terms.version} · New members claiming every day and completing every mission.
        Assumes unchanged tiers and full platform allowance.
      </p>
      <p>
        Standard / VIP · Missions {terms.mission} / {terms.missionVip} Diamonds per day · 30-day
        caps {terms.freeLimit} / {terms.vipLimit}.
      </p>
      <div className="reward-ops-fields">
        <label>
          Standard
          <input
            type="number"
            min={0}
            max={1000000}
            defaultValue={100}
            onChange={(e) => setFree(e.target.valueAsNumber)}
          />
        </label>
        <label>
          VIP
          <input
            type="number"
            min={0}
            max={1000000}
            defaultValue={0}
            onChange={(e) => setVip(e.target.valueAsNumber)}
          />
        </label>
      </div>
      <output>
        {cost === null
          ? 'Use whole counts up to 1,000,000'
          : cost.toLocaleString('en-US') + ' promotional Diamonds'}
      </output>
    </details>
  );
}
type Run = (action: string, input: Input) => Promise<boolean>;
function Proposal({ board, run, busy }: { board: Board; run: Run; busy: boolean }) {
  async function submit(event: FormEvent<HTMLFormElement>) {
    const form = event.currentTarget;
    const values = fields(event);
    if (await run('create', values)) form.reset();
  }
  return (
    <details>
      <summary>Plan a drop · {board.scope || 'All clubs'}</summary>
      <p>
        Platform staff review each proposal before publication. One permanent cosmetic per eligible
        member, with no chip or Diamond cost. Existing owners skip this drop.
      </p>
      <form onSubmit={submit}>
        <label>
          Event name
          <input name="title" required minLength={3} maxLength={54} />
        </label>
        <label>
          Permanent reward
          <select name="item" required>
            {board.catalog?.map((i) => (
              <option key={i.id} value={i.id}>
                {i.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Required receipt
          <select name="lane">
            <option value="arena">Daily Check-In</option>
            <option value="missions">Daily Missions</option>
          </select>
        </label>
        <div className="reward-ops-fields">
          <label>
            First day
            <input
              type="date"
              name="starts"
              min={board.today}
              defaultValue={board.today}
              required
            />
          </label>
          <label>
            Last day
            <input type="date" name="ends" min={board.today} required />
          </label>
          <label>
            Days needed
            <input name="goal" type="number" min={1} max={90} defaultValue={1} required />
          </label>
          <label>
            Copies available
            <input name="budget" type="number" min={1} max={100000} defaultValue={100} required />
          </label>
        </div>
        <small>
          Chicago dates, up to 90 days. Receipts from the first day count. Terms lock when saved.
        </small>
        <button type="submit" disabled={busy || !board.catalog?.length}>
          Save for review
        </button>
      </form>
    </details>
  );
}
function Reports({ board, run, busy }: { board: Board; run: Run; busy: boolean }) {
  return (
    <>
      <h3>Last 30 reward dates</h3>
      {board.totals?.map((t) => (
        <article key={t.lane}>
          <strong>
            {t.lane.toUpperCase()} · {t.paid.toLocaleString('en-US')} Diamonds
          </strong>
          <p>
            {t.members} members · {t.claims} receipts · {t.capped} at cap · {t.unavailable} issuer
            failures
          </p>
        </article>
      ))}
      {!board.totals?.length && <p>No receipts in this period.</p>}
      {board.terms ? (
        <Simulator terms={board.terms} />
      ) : (
        <p>Projection unavailable until full calendar terms are active.</p>
      )}
      <details>
        <summary>
          Open receipt reports · {board.cases.length}
          {board.cases.length === 30 ? ' (oldest first)' : ''}
        </summary>
        {board.cases.map((c) => (
          <article key={c.id}>
            <strong>
              {c.lane} · {c.reward_date} · {c.id.slice(0, 8)}
            </strong>
            <small>Member {c.user_id}</small>
            <p>{c.reason}</p>
            <p>
              Receipt · {c.diamonds} Diamonds · {c.funding_reason || 'No funding decision'} ·{' '}
              {c.items.join(', ')}
            </p>
            <p>
              {c.lane === 'arena' ? 'Shared Hub and Arena check-in' : 'Missions'} · Journal{' '}
              {c.journal} · Wallet {c.wallet} ·{' '}
              {c.journal === c.wallet ? 'Totals match' : 'Review difference'}
            </p>
            <form onSubmit={(e) => void run('resolve', { id: c.id, ...fields(e) })}>
              <label>
                Reply to member
                <textarea name="resolution" required minLength={5} maxLength={300} />
              </label>
              <small>
                Closing a report never adjusts a balance. Use the adjustment review process for any
                correction.
              </small>
              <button type="submit" disabled={busy}>
                Resolve report
              </button>
            </form>
          </article>
        ))}
      </details>
      <details>
        <summary>Last 50 staff and support actions</summary>
        {board.audit?.map((log, index) => (
          <article key={index}>
            <strong>
              {log.action} · {log.title || log.subject}
            </strong>
            <small>
              {new Date(log.happened_at).toLocaleString()} · {log.actor}
            </small>
            {log.resolution}
          </article>
        ))}
      </details>
    </>
  );
}
function Panel({ player }: { player?: Player }) {
  const member = player?.member;
  const club = player?.clubId || null;
  const [offset, setOffset] = useState(0);
  const [board, setBoard] = useState<Board | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const counter = useRef(0);
  async function refresh() {
    const seq = ++counter.current;
    try {
      const data = await request<Board>(
        member,
        player ? 'list' : 'desk',
        player ? { club } : { offset }
      );
      if (!Array.isArray(data.events) || !Array.isArray(data.cases))
        throw new Error('Invalid event response');
      if (seq === counter.current) {
        setBoard(data);
        setError('');
      }
    } catch {
      if (seq === counter.current) {
        setBoard(null);
        setError('Unable to confirm current rewards.');
      }
    }
  }
  useEffect(() => {
    void refresh();
    return () => {
      ++counter.current;
    };
  }, [member, club, player?.progressKey, offset]);
  const locked = useRef(false);
  async function run(action: string, input: Input) {
    if (locked.current) return false;
    locked.current = true;
    setBusy(true);
    setNotice('');
    try {
      await request(member, action, { ...input, club });
      setNotice(
        action === 'claim'
          ? 'Reward added to your collection.'
          : action === 'create'
            ? 'Proposal saved for staff review.'
            : 'Change recorded.'
      );
      await refresh();
      if (action === 'claim') player?.onChange();
      return true;
    } catch {
      setNotice(
        'Could not confirm that change. Review current status, dates and eligibility before retrying.'
      );
      await refresh();
      return false;
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  if (!board && !error) return null;
  if (player && board && !board.manage && !board.events.length && !board.cases.length && !notice)
    return null;
  return (
    <section className="reward-ops" aria-label={player ? 'Seasonal rewards' : 'Reward management'}>
      <div className="reward-ops-heading">
        <h3>{player ? 'Seasonal rewards' : 'Reward management'}</h3>
        <button type="button" disabled={busy} onClick={() => void refresh()}>
          Refresh
        </button>
      </div>
      <span role="status">
        {notice} {error}
      </span>
      {board && (
        <>
          {!player && <Reports board={board} run={run} busy={busy} />}
          {player && board.cases.length > 0 && (
            <details>
              <summary>Recent support reports</summary>
              {board.cases.map((c) => (
                <article key={c.id}>
                  <strong>
                    {c.reward_date} · {c.lane} · {c.id.slice(0, 8)}
                  </strong>
                  <p>{c.resolution || 'Awaiting review'}</p>
                </article>
              ))}
            </details>
          )}
          {board.manage && <Proposal board={board} run={run} busy={busy} />}
          {!player && (offset > 0 || board.events.length > 100) && (
            <div className="reward-ops-fields">
              <button
                type="button"
                disabled={busy || offset === 0}
                onClick={() => setOffset(offset - 100)}
              >
                Newer drops
              </button>
              <button
                type="button"
                disabled={busy || board.events.length <= 100}
                onClick={() => setOffset(offset + 100)}
              >
                Older drops
              </button>
            </div>
          )}
          {board.events.slice(0, 100).map((e) => {
            const lane = e.lane === 'arena' ? 'daily check-in' : 'mission';
            return (
              <article key={e.id}>
                <small>
                  {e.brand || 'All clubs'} · {e.starts} – {e.ends} CT
                </small>
                <strong>{e.title}</strong>
                <p>
                  {e.label} · {e.budget - e.issued} of {e.budget} left
                </p>
                {player && e.active && e.starts <= board.today ? (
                  <>
                    <progress
                      value={Math.min(e.goal, e.progress)}
                      max={e.goal}
                      aria-label={e.title}
                    />
                    <p>
                      {Math.min(e.goal, e.progress)} / {e.goal} {lane} days · Any qualifying dates
                      count
                    </p>
                    {e.claimed ? (
                      <strong>Collected</strong>
                    ) : e.available && e.progress >= e.goal ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void run('claim', { id: e.id })}
                      >
                        Claim {e.label}
                      </button>
                    ) : (
                      !e.available && (
                        <small>
                          {e.issued === e.budget ? 'Sold out' : 'Already owned or unavailable'}
                        </small>
                      )
                    )}
                  </>
                ) : (
                  <p>
                    {e.goal} {lane} {e.goal === 1 ? 'day' : 'days'} ·{' '}
                    {e.active ? 'Published' : 'Unpublished'}
                  </p>
                )}
                {!player && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void run('toggle', { id: e.id, revision: e.revision })}
                  >
                    {e.active ? 'Pause' : 'Publish'} drop
                  </button>
                )}
              </article>
            );
          })}
        </>
      )}
    </section>
  );
}
export function RewardEvents(props: Player) {
  return <Panel key={props.member + ':' + props.clubId} player={props} />;
}
export default function RewardAdmin() {
  return <Panel />;
}
