/** @jsxImportSource ../../lib/rewardText */
import { projection } from './rewardProjection';
import { useCallback, useEffect, useState, useRef, type FormEvent } from 'react';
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
      setMessage(ticket.resolution || 'Report Recorded · ' + ticket.id.slice(0, 8));
      setSent(true);
    } catch {
      setMessage('Unable To Confirm This Report. Retry With The Same Receipt.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="reward-ops">
      <summary>Report A Problem</summary>
      {!sent && (
        <form onSubmit={submit}>
          <label>
            What Happened On {date}?
            <textarea name="reason" minLength={5} maxLength={300} required />
          </label>
          <button disabled={busy} type="submit">
            Send To Support
          </button>
        </form>
      )}
      <span role="status">{message}</span>
    </details>
  );
}
function Simulator({ terms }: { terms: Terms }) {
  const [free, setFree] = useState(100);
  const [vip, setVip] = useState(0);
  const cost = projection(terms, free, vip);
  return (
    <details>
      <summary>30-Day Issuance Simulator</summary>
      <p>
        Terms v{terms.version} · New Members Claiming Every Day And Completing Every Mission.
        Assumes Unchanged Tiers And Full Platform Allowance.
      </p>
      <p>
        Standard / VIP · Missions {terms.mission} / {terms.missionVip} Diamonds Per Day · 30-Day
        Caps {terms.freeLimit} / {terms.vipLimit}.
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
          ? 'Use Whole Counts Up To 1,000,000'
          : cost.toLocaleString('en-US') + ' Promotional Diamonds'}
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
      <summary>Plan A Drop · {board.scope || 'All Clubs'}</summary>
      <p>
        Platform Staff Review Each Proposal Before Publication. One Permanent Cosmetic Per Eligible
        Member, With No Chip Or Diamond Cost. Existing Owners Skip This Drop.
      </p>
      <form onSubmit={submit}>
        <label>
          Event Name
          <input name="title" required minLength={3} maxLength={54} />
        </label>
        <label>
          Permanent Reward
          <select name="item" required>
            {board.catalog?.map((i) => (
              <option key={i.id} value={i.id}>
                {i.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Required Receipt
          <select name="lane">
            <option value="arena">Daily Check-In</option>
            <option value="missions">Daily Missions</option>
          </select>
        </label>
        <div className="reward-ops-fields">
          <label>
            First Day
            <input
              type="date"
              name="starts"
              min={board.today}
              defaultValue={board.today}
              required
            />
          </label>
          <label>
            Last Day
            <input type="date" name="ends" min={board.today} required />
          </label>
          <label>
            Days Needed
            <input name="goal" type="number" min={1} max={90} defaultValue={1} required />
          </label>
          <label>
            Copies Available
            <input name="budget" type="number" min={1} max={100000} defaultValue={100} required />
          </label>
        </div>
        <small>
          Chicago Dates, Up To 90 Days. Receipts From The First Day Count. Terms Lock When Saved.
        </small>
        <button type="submit" disabled={busy || !board.catalog?.length}>
          Save For Review
        </button>
      </form>
    </details>
  );
}
function Reports({ board, run, busy }: { board: Board; run: Run; busy: boolean }) {
  return (
    <>
      <h3>Last 30 Reward Dates</h3>
      {board.totals?.map((t) => (
        <article key={t.lane}>
          <strong>
            {t.lane.toUpperCase()} · {t.paid.toLocaleString('en-US')} Diamonds
          </strong>
          <p>
            {t.members} Members · {t.claims} Receipts · {t.capped} At Cap · {t.unavailable} Issuer
            Failures
          </p>
        </article>
      ))}
      {!board.totals?.length && <p>No Receipts In This Period.</p>}
      {board.terms ? (
        <Simulator terms={board.terms} />
      ) : (
        <p>Activate The Full Reward Calendar To Use The Issuance Simulator.</p>
      )}
      <details>
        <summary>
          Open Receipt Reports · {board.cases.length}
          {board.cases.length === 30 ? ' (Oldest First)' : ''}
        </summary>
        {board.cases.map((c) => (
          <article key={c.id}>
            <strong>
              {c.lane} · {c.reward_date} · {c.id.slice(0, 8)}
            </strong>
            <small>Member {c.user_id}</small>
            <p>{c.reason}</p>
            <p>
              Receipt · {c.diamonds} Diamonds · {c.funding_reason || 'No Funding Decision'} ·{' '}
              {c.items.join(', ')}
            </p>
            <p>
              {c.lane === 'arena' ? 'Shared Hub And Arena Check-In' : 'Missions'} · Journal{' '}
              {c.journal} · Wallet {c.wallet} ·{' '}
              {c.journal === c.wallet ? 'Totals Match' : 'Review Difference'}
            </p>
            <form onSubmit={(e) => void run('resolve', { id: c.id, ...fields(e) })}>
              <label>
                Reply To Member
                <textarea name="resolution" required minLength={5} maxLength={300} />
              </label>
              <small>
                Closing A Report Never Adjusts A Balance. Use The Adjustment Review Process For Any
                Correction.
              </small>
              <button type="submit" disabled={busy}>
                Resolve Report
              </button>
            </form>
          </article>
        ))}
      </details>
      <details>
        <summary>Last 50 Staff And Support Actions</summary>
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
  const isPlayer = Boolean(player);
  const refresh = useCallback(async () => {
    const seq = ++counter.current;
    try {
      const data = await request<Board>(
        member,
        isPlayer ? 'list' : 'desk',
        isPlayer ? { club } : { offset }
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
        setError('Unable To Confirm Current Rewards.');
      }
    }
  }, [member, club, isPlayer, offset]);
  useEffect(() => {
    const requests = counter;
    void refresh();
    return () => {
      requests.current += 1;
    };
  }, [refresh, player?.progressKey]);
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
          ? 'Reward Added To Your Collection.'
          : action === 'create'
            ? 'Proposal Saved For Staff Review.'
            : 'Change Recorded.'
      );
      await refresh();
      if (action === 'claim') player?.onChange();
      return true;
    } catch {
      setNotice(
        'Could Not Confirm That Change. Review Current Status, Dates And Eligibility Before Retrying.'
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
    <section className="reward-ops" aria-label={player ? 'Seasonal Rewards' : 'Reward Management'}>
      <div className="reward-ops-heading">
        <h3>{player ? 'Seasonal Rewards' : 'Reward Management'}</h3>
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
              <summary>Recent Support Reports</summary>
              {board.cases.map((c) => (
                <article key={c.id}>
                  <strong>
                    {c.reward_date} · {c.lane} · {c.id.slice(0, 8)}
                  </strong>
                  <p>{c.resolution || 'Awaiting Review'}</p>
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
                Newer Drops
              </button>
              <button
                type="button"
                disabled={busy || board.events.length <= 100}
                onClick={() => setOffset(offset + 100)}
              >
                Older Drops
              </button>
            </div>
          )}
          {board.events.slice(0, 100).map((e) => {
            const lane = e.lane === 'arena' ? 'Daily Check-In' : 'Mission';
            return (
              <article key={e.id}>
                <small>
                  {e.brand || 'All Clubs'} · {e.starts} - {e.ends} CT
                </small>
                <strong>{e.title}</strong>
                <p>
                  {e.label} · {e.budget - e.issued} Of {e.budget} Left
                </p>
                {player && e.active && e.starts <= board.today ? (
                  <>
                    <progress
                      value={Math.min(e.goal, e.progress)}
                      max={e.goal}
                      aria-label={e.title}
                    />
                    <p>
                      {Math.min(e.goal, e.progress)} / {e.goal} {lane} Days · Any Qualifying Dates
                      Count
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
                          {e.issued === e.budget ? 'Sold Out' : 'Already Owned Or Unavailable'}
                        </small>
                      )
                    )}
                  </>
                ) : (
                  <p>
                    {e.goal} {lane} {e.goal === 1 ? 'Day' : 'Days'} ·{' '}
                    {e.active ? 'Published' : 'Unpublished'}
                  </p>
                )}
                {!player && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void run('toggle', { id: e.id, revision: e.revision })}
                  >
                    {e.active ? 'Pause' : 'Publish'} Drop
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
