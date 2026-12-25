import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { PROMO_BANNERS, PROMO_ICONS, promoBannerUrl, promoIconUrl } from '../../lib/promoArt';
import { titleCase } from '../../utils/titleCase';
import {
  AUDIENCES,
  autoWeek,
  DESTINATIONS,
  draftFrom,
  engineError,
  isDepositKind,
  PROMO_TEMPLATES,
  promoChips,
  promoPayload,
  promoProblem,
  type Audience,
  type Destination,
  type EngineView,
  type PromoDraft,
} from '../../lib/promoCampaigns';
import './ClubPromotions.css';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const STATUS = { draft: 'Draft', live: 'Live', paused: 'Paused', ended: 'Ended' } as const;
const artName = (key: string) => titleCase(key.replace(/-/g, ' '));

/**
 * THE PROMO GENERATING ENGINE (Dan, 2026-12-22: "EASILY CREATE, USE THESE
 * IMAGES, AND AUTO CREATE THE PROMO'S"). Pick a template, change what you like,
 * save it or launch it; Auto Build A Week makes a full set of drafts at once.
 * The server decides who sees this panel and which fund they may use.
 */
export default function PromoEngine({
  clubId,
  round,
  onRead,
  onAllowed,
  onSaved,
}: {
  clubId: string;
  round: number;
  onRead: (unread: boolean) => void;
  /** Whether the server showed this person the panel. */
  onAllowed?: (allowed: boolean) => void;
  onSaved: () => void;
}) {
  const [view, setView] = useState<EngineView | null>(null);
  const [draft, setDraft] = useState<PromoDraft | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [ending, setEnding] = useState<string | null>(null);
  const live = useRef(true);
  const call = useCallback(
    async (action: string | null, payload: unknown): Promise<EngineView | null> => {
      const { data, error } = await supabase.rpc('fn_club_promo_engine', {
        p_club_id: clubId,
        p_action: action,
        p_payload: payload,
      });
      if (error) throw error;
      return data?.allowed === true ? (data as EngineView) : null;
    },
    [clubId]
  );
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  useEffect(() => {
    let current = true;
    call(null, null).then(
      (answer) => {
        if (!current) return;
        onRead(false);
        onAllowed?.(answer !== null);
        setView(answer);
      },
      () => current && onRead(true)
    );
    return () => {
      current = false;
    };
  }, [call, onAllowed, onRead, round]);
  if (!view) return null;

  const funds = (['union', 'club'] as const).filter((f) => view.funds[f] !== undefined);
  const defaultFund = funds[0] ?? 'club';

  async function act(action: string, payload: unknown, done: string): Promise<EngineView | null> {
    if (busy) return null;
    setBusy(true);
    setNote('Saving');
    try {
      const answer = await call(action, payload);
      if (!answer) throw new Error('Refused');
      if (!live.current) return null;
      setView(answer);
      setNote(done);
      onSaved();
      return answer;
    } catch (error) {
      if (live.current) setNote(engineError(error));
      return null;
    } finally {
      if (live.current) setBusy(false);
    }
  }
  async function save(launch: boolean) {
    if (!draft) return;
    const problem = promoProblem(draft);
    if (problem) return setNote(problem);
    const saved = await act('save', [promoPayload(draft)], 'Promo Saved');
    if (!saved || !live.current) return;
    setDraft(null);
    if (launch) await launchOne(saved.saved[0]);
  }
  const launchOne = (id: string) =>
    act('status', { id, status: 'live' }, 'Your Promo Is Live On This Page');

  const set = (change: Partial<PromoDraft>) => draft && setDraft({ ...draft, ...change });
  const field = (
    key:
      | 'title'
      | 'blurb'
      | 'match_percent'
      | 'min_deposit'
      | 'max_bonus'
      | 'reward'
      | 'weekly_budget'
      | 'max_claims'
      | 'holdout_percent'
      | 'task_url'
      | 'from'
      | 'to'
      | 'starts_at'
      | 'ends_at',
    label: string,
    type: 'text' | 'number' | 'time' | 'datetime-local' | 'url' = 'text'
  ) => (
    <label>
      {label}
      <input
        type={type === 'number' ? 'text' : type}
        inputMode={type === 'number' ? 'decimal' : undefined}
        className={type === 'text' || type === 'url' ? 'promo-engine__wide' : undefined}
        value={draft?.[key] ?? ''}
        onChange={(e) => set({ [key]: e.target.value })}
      />
    </label>
  );
  const art = (kind: 'banner' | 'icon') => (
    <fieldset className="promo-engine__art" data-kind={kind}>
      <legend>{kind === 'banner' ? 'Picture' : 'Icon'}</legend>
      {(kind === 'banner' ? PROMO_BANNERS : PROMO_ICONS).map((key) => (
        <button
          key={key}
          type="button"
          aria-label={artName(key)}
          aria-pressed={draft?.[kind] === key}
          onClick={() => set({ [kind]: key })}
        >
          <img
            src={kind === 'banner' ? promoBannerUrl(key as never) : promoIconUrl(key as never)}
            alt=""
            loading="lazy"
          />
        </button>
      ))}
    </fieldset>
  );
  const running = view.campaigns.filter((c) => c.status !== 'ended');

  return (
    <section
      className="arena-case arena-ops-case club-offers-owner promo-engine"
      aria-label="Promo Engine"
    >
      <h2 className="arena-section-title">
        Promo Engine <small>Owner Only</small>
      </h2>
      <dl>
        {funds.map((f) => (
          <div className="arena-meter" key={f}>
            <dt>{f === 'union' ? 'Union Promo Fund' : 'Club Promo Wallet'}</dt>
            <dd>{promoChips(Math.floor(view.funds[f] ?? 0))}</dd>
          </div>
        ))}
        <div className="arena-meter">
          <dt>Live Promos</dt>
          <dd>{view.campaigns.filter((c) => c.status === 'live').length}</dd>
        </div>
      </dl>

      {view.reviews.length > 0 && (
        <>
          <h3>Tasks To Approve</h3>
          <ul className="promo-engine__list">
            {view.reviews.map((r) => (
              <li key={r.id}>
                <span>
                  <b>{r.player}</b> {r.title}, {promoChips(r.amount)} Chips
                  <small>{r.proof}</small>
                </span>
                <span className="arena-switch">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void act('review', { id: r.id, approve: true }, 'Approved And Paid')
                    }
                  >
                    Pay
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void act('review', { id: r.id, approve: false }, 'Declined')}
                  >
                    Decline
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}

      {!draft && (
        <>
          <h3>Create A Promo</h3>
          <div className="promo-engine__templates">
            {PROMO_TEMPLATES.map((x) => (
              <button
                key={x.key}
                type="button"
                onClick={() => {
                  setNote('');
                  setDraft({ ...x.draft, fund: defaultFund });
                }}
              >
                <img src={promoBannerUrl(x.draft.banner)} alt="" loading="lazy" />
                <span>{x.label}</span>
              </button>
            ))}
          </div>
          <div className="arena-switch">
            <button
              type="button"
              className="club-offers-owner__save"
              disabled={busy}
              onClick={() => {
                const week = autoWeek(
                  defaultFund,
                  running.map((c) => c.title)
                );
                if (week.length === 0) return setNote('Your Auto Built Week Is Already Here');
                void act(
                  'save',
                  week.map(promoPayload),
                  `${week.length} Drafts Made. Launch The Ones You Want`
                );
              }}
            >
              Auto Build A Week
            </button>
          </div>
        </>
      )}

      {draft && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save(false);
          }}
        >
          <h3>{draft.id ? 'Edit Promo' : 'New Promo'}</h3>
          {!draft.id && funds.length > 1 && (
            <div className="arena-switch" role="group" aria-label="Who Pays">
              {funds.map((f) => (
                <button
                  key={f}
                  type="button"
                  aria-pressed={draft.fund === f}
                  onClick={() => set({ fund: f })}
                >
                  {f === 'union' ? 'All Union Clubs' : 'This Club Only'}
                </button>
              ))}
            </div>
          )}
          {field('title', 'Name')}
          {field('blurb', 'One Line To Players')}
          {isDepositKind(draft.kind) && (
            <>
              {field('match_percent', 'Bonus Percent', 'number')}
              {draft.kind === 'deposit_reload' &&
                field('min_deposit', 'Smallest Deposit', 'number')}
              {field('max_bonus', 'Most Chips Per Player', 'number')}
            </>
          )}
          {(draft.kind === 'chip_drop' || draft.kind === 'micro_task') && (
            <>
              {field('reward', 'Chips Per Player', 'number')}
              {field('max_claims', 'Player Limit Each Time', 'number')}
              <label>
                Each Player Can Claim
                <select
                  value={draft.cadence}
                  onChange={(e) => set({ cadence: e.target.value as PromoDraft['cadence'] })}
                >
                  <option value="once">Once</option>
                  <option value="daily">Every Day</option>
                  <option value="weekly">Every Week</option>
                </select>
              </label>
            </>
          )}
          {draft.kind !== 'spotlight' && field('weekly_budget', 'Weekly Budget', 'number')}
          <label>
            Who Sees It
            <select
              value={draft.audience}
              onChange={(e) => set({ audience: e.target.value as Audience })}
            >
              {Object.entries(AUDIENCES).map(([key, name]) => (
                <option key={key} value={key}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          {field('holdout_percent', 'Percent Held Out To Compare', 'number')}
          <p>Held Out Players Never See It, So Promo Results Can Show What It Changed.</p>
          {draft.kind === 'spotlight' && (
            <label>
              Opens
              <select
                value={draft.destination}
                onChange={(e) => set({ destination: e.target.value as Destination })}
              >
                {Object.entries(DESTINATIONS).map(([key, name]) => (
                  <option key={key} value={key}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {draft.kind === 'micro_task' && (
            <>
              {field('task_url', 'Link To The Site', 'url')}
              <label className="promo-engine__steps">
                What Players Must Do
                <textarea
                  rows={3}
                  maxLength={400}
                  value={draft.task_steps}
                  onChange={(e) => set({ task_steps: e.target.value })}
                />
              </label>
            </>
          )}
          {!isDepositKind(draft.kind) && (
            <>
              <div className="arena-switch promo-engine__days" role="group" aria-label="Days">
                {DAYS.map((day, i) => (
                  <button
                    key={day}
                    type="button"
                    aria-pressed={draft.weekdays.includes(i)}
                    onClick={() =>
                      set({
                        weekdays: draft.weekdays.includes(i)
                          ? draft.weekdays.filter((d) => d !== i)
                          : [...draft.weekdays, i].sort(),
                      })
                    }
                  >
                    {day}
                  </button>
                ))}
              </div>
              <p>No Day Lit Means Every Day. Hours Are Chicago Time.</p>
              {field('from', 'Opens At', 'time')}
              {field('to', 'Closes At', 'time')}
              {field('starts_at', 'First Day', 'datetime-local')}
              {field('ends_at', 'Last Day', 'datetime-local')}
            </>
          )}
          {art('banner')}
          {art('icon')}
          <div className="arena-switch">
            <button type="submit" disabled={busy}>
              {draft.id ? 'Save' : 'Save Draft'}
            </button>
            {!draft.id && (
              <button
                type="button"
                className="club-offers-owner__save"
                disabled={busy}
                onClick={() => void save(true)}
              >
                Launch Now
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setDraft(null);
                setNote('');
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
      {note && <p role="status">{note}</p>}

      <h3>Your Promos</h3>
      {view.campaigns.length === 0 && <p>None Yet. Pick A Template Or Auto Build A Week.</p>}
      <ul className="promo-engine__list">
        {view.campaigns.map((c) => (
          <li key={c.id} data-status={c.status}>
            <span>
              <b>{c.title}</b> {STATUS[c.status]}
              {c.status === 'live' &&
                !c.can_pay &&
                ', Shown As Used Up Until The Fund Or Weekly Budget Can Pay It'}
              <small>
                {c.kind === 'spotlight'
                  ? 'Opens A Page, Pays Nothing'
                  : `${promoChips(c.claims)} Paid, ${promoChips(c.chips_paid)} Chips, ${promoChips(c.paid_this_week)} Of ${promoChips(Number(c.weekly_budget))} This Week`}
                {c.budget?.used_up && ', Budget Used Up Until Monday'}
              </small>
            </span>
            {c.status !== 'ended' && (
              <span className="arena-switch">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    c.status === 'live'
                      ? void act('status', { id: c.id, status: 'paused' }, 'Paused')
                      : void launchOne(c.id)
                  }
                >
                  {c.status === 'live' ? 'Pause' : 'Launch'}
                </button>
                <button type="button" disabled={busy} onClick={() => setDraft(draftFrom(c))}>
                  Edit
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onBlur={() => setEnding(null)}
                  onClick={() => {
                    if (ending !== c.id) return setEnding(c.id);
                    setEnding(null);
                    void act('status', { id: c.id, status: 'ended' }, 'Ended');
                  }}
                >
                  {ending === c.id ? 'End For Good?' : 'End'}
                </button>
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
