/** @jsxImportSource ../../lib/rewardText */
import { useState, useEffect, useRef, useCallback } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { supabase } from '../../lib/supabase';
import { withClubContext, readClubContextParam } from '../../utils/clubScopedPath';
import { assetRoot, type Pilot, type Catalog } from './memberRewards';
import { CollectionStudio } from './CollectionStudio';
import { RewardReminders } from './RewardReminders';
import { setLocale } from '../../i18n';
import { rewardLanguages, rewardLocale } from '../../lib/rewardText/translate';
import './RewardCenter.css';

type Badge = { id: string; name: string; pin: boolean };
type Profile = { level: number; badges: Badge[] };
type Summary = Profile & {
  xp: number;
  stats: {
    month: number;
    diamonds: number;
    missions: number;
    best: number;
    checkins: number;
    trophies: number;
  };
  prefs: {
    hour?: number;
    large?: boolean;
    quiet?: boolean;
    public?: boolean;
    compact?: boolean;
    intro?: boolean;
  };
};
type Receipt = {
  date: string;
  lane: string;
  ordinal: number;
  diamonds: number;
  reason: string | null;
  items: string[];
};
type Entry = Record<string, boolean | string | number>;
const valid = (id: string) => /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id);
const ranks = [
  [100, 'Royal Flush'],
  [75, 'Straight Flush'],
  [50, 'Four Of A Kind'],
  [40, 'Full House'],
  [30, 'Flush'],
  [20, 'Straight'],
  [10, 'Three Of A Kind'],
  [5, 'Two Pair'],
  [1, 'Pair'],
] as const;
const rank = (level: number) => ranks.find(([n]) => level >= n)?.[1];
async function request(member: string, action: string, input: Entry = {}, target?: string) {
  const {
    data: { session },
    error: sessionError,
  } = await supabase.auth.getSession();
  if (sessionError || session?.user.id !== member) throw new Error('Sign In Again');
  const { data, error } = await supabase
    .rpc('sp_reward_center_v1', {
      p_member: member,
      p_action: action,
      p_input: input,
      p_target: target ?? null,
    })
    .setHeader('Authorization', 'Bearer ' + session.access_token);
  if (error || !data || typeof data !== 'object') throw new Error('Reward Record Unavailable');
  return data;
}
function useProgress(member: string, revision: string | number) {
  const [data, setData] = useState<Summary>();
  const [error, setError] = useState(false);
  const [saving, setSaving] = useState(false);
  const version = useRef(0);
  const locked = useRef(false);
  const reload = useCallback(
    async (input?: Entry) => {
      if (!valid(member) || locked.current) return;
      const token = ++version.current;
      if (input) {
        locked.current = true;
        setSaving(true);
      }
      setError(false);
      try {
        const result = await request(member, input ? 'save' : 'status', input);
        if (
          !result.stats ||
          !result.prefs ||
          !Array.isArray(result.badges) ||
          !Number.isInteger(result.level)
        )
          throw new Error();
        if (token === version.current) setData(result);
      } catch {
        if (token === version.current) setError(true);
      } finally {
        if (input) {
          locked.current = false;
          if (token === version.current) setSaving(false);
        }
      }
    },
    [member]
  );
  useEffect(() => {
    const read = () => {
      if (!document.hidden) void reload();
    };
    void reload();
    window.addEventListener('online', read);
    document.addEventListener('visibilitychange', read);
    return () => {
      window.removeEventListener('online', read);
      document.removeEventListener('visibilitychange', read);
    };
  }, [reload, revision]);
  useEffect(
    () => () => {
      version.current++;
    },
    []
  );
  return {
    data,
    saving,
    save: (key: string, value: boolean | number, id?: string) =>
      void reload({ key, value, ...(id ? { id } : {}) }),
    message: error ? (
      <p role="alert">
        Couldn’t Verify Your Rewards.{' '}
        <button type="button" onClick={() => void reload()}>
          Refresh
        </button>
      </p>
    ) : !data && valid(member) ? (
      <p role="status">Loading Progress…</p>
    ) : null,
  };
}
export function PublicTrophies({ member, target }: { member: string; target: string }) {
  const [profile, setProfile] = useState<Profile>();
  useEffect(() => {
    if (!valid(member) || !valid(target)) return;
    let active = true;
    void request(member, 'profile', {}, target)
      .then((result) => {
        if (active && Array.isArray(result.badges) && rank(result.level)) setProfile(result);
      })
      .catch(() => {
        if (active) setProfile(undefined);
      });
    return () => {
      active = false;
    };
  }, [member, target]);
  return profile ? (
    <section className="rc-room" aria-label="Featured Trophies">
      <strong>
        {rank(profile.level)} · Level {profile.level}
      </strong>
      {profile.badges.map((b) => (
        <span key={b.id}> · {b.name}</span>
      ))}
    </section>
  ) : null;
}
export function TrophyRoom({ member, revision }: { member: string; revision: number }) {
  const { data, saving, save, message } = useProgress(member, revision);
  if (!data) return message;
  const count = data.badges.filter((b) => b.pin).length;
  return (
    <details className="rc-room">
      <summary>Trophy Room · {count} / 3 Featured</summary>
      <p>
        Choose Up To Three Earned Trophies. Your Level And Featured Trophies Stay Private Until You
        Share Them.
      </p>
      {message}
      <label>
        <input
          type="checkbox"
          checked={!!data.prefs.public}
          disabled={saving}
          onChange={(e) => save('public', e.target.checked)}
        />{' '}
        Show On My Profile
      </label>
      {!data.badges.length && <p>Unlock Your First Achievement Below To Feature It Here.</p>}
      <div className="rc-grid">
        {data.badges.map((b) => (
          <button
            type="button"
            aria-pressed={b.pin}
            key={b.id}
            disabled={saving || (!b.pin && count >= 3)}
            onClick={() => save('pin', !b.pin, b.id)}
          >
            {b.pin ? '★ ' : ''}
            {b.name}
          </button>
        ))}
      </div>
    </details>
  );
}
function Archive({ member, catalog }: { member: string; catalog: Catalog }) {
  const [lane, setLane] = useState('all'),
    [offset, setOffset] = useState(0),
    [attempt, setAttempt] = useState(0);
  const [rows, setRows] = useState<Receipt[] | null>();
  useEffect(() => {
    let active = true;
    setRows(undefined);
    void request(member, 'archive', { lane, offset })
      .then((result) => {
        if (active) setRows(Array.isArray(result.receipts) ? result.receipts : null);
      })
      .catch(() => {
        if (active) setRows(null);
      });
    return () => {
      active = false;
    };
  }, [member, lane, offset, attempt]);
  return (
    <>
      <label>
        Reward Source{' '}
        <select
          value={lane}
          onChange={(e) => {
            setOffset(0);
            setLane(e.target.value);
          }}
        >
          {Object.entries({
            all: 'All Rewards',
            arena: 'Check-In',
            hub: 'World Hub',
            missions: 'Missions',
          }).map(([k, name]) => (
            <option key={k} value={k}>
              {name}
            </option>
          ))}
        </select>
      </label>
      {rows === null ? (
        <button type="button" onClick={() => setAttempt((x) => x + 1)}>
          Retry History
        </button>
      ) : !rows ? (
        <p role="status">Loading Receipts…</p>
      ) : rows.length === 0 ? (
        <p>No Receipts Yet</p>
      ) : (
        rows.slice(0, 20).map((row) => (
          <article className="rc-receipt" key={row.lane + row.date}>
            <strong>
              {row.date} · {row.lane} · Day {row.ordinal}
            </strong>
            <div>
              {row.diamonds} Diamonds{' '}
              {row.reason && row.reason !== 'funded' ? ' · ' + row.reason.replace(/_/g, ' ') : ''}
            </div>
            {(row.items ?? []).map((item) => (
              <small key={item}>{catalog.index.find((x) => x.id === item)?.label ?? item} </small>
            ))}
          </article>
        ))
      )}
      {offset > 0 && (
        <button type="button" onClick={() => setOffset(offset - 20)}>
          Newer
        </button>
      )}
      {rows && rows.length > 20 && (
        <button type="button" onClick={() => setOffset(offset + 20)}>
          Older
        </button>
      )}
    </>
  );
}
const tabs = ['Progress', 'Collection', 'History', 'Settings'] as const;
export function RewardCenter({
  member,
  pilot,
  catalog,
  refresh,
}: {
  member: string;
  pilot: Pilot;
  catalog: Catalog;
  refresh: () => void;
}) {
  const [tab, select] = useState<(typeof tabs)[number]>();
  const club = readClubContextParam(useLocation().search);
  const section = useRef<HTMLElement>(null);
  const { data, saving, save, message } = useProgress(
    member,
    [pilot.date, pilot.day, pilot.claimed, pilot.diamonds, pilot.owned.length].join(':')
  );
  const ready = Boolean(data);
  const { large, quiet, compact, hour, intro } = data?.prefs ?? {};
  useEffect(() => {
    const el = section.current?.closest('.mr-arena');
    if (!el) return;
    el.classList.toggle('rc-large', !!large);
    el.classList.toggle('rc-quiet', !!quiet);
    el.classList.toggle('rc-compact', !!compact);
    return () => el.classList.remove('rc-large', 'rc-quiet', 'rc-compact');
  }, [large, quiet, compact, ready]);
  if (!data) return message;
  const { stats, level, xp } = data;
  // Asked once: either answer is saved to the account, and no answer stays private.
  const askToShare = pilot.claimed && !tab && data.prefs.public === undefined;
  const next = [...ranks].reverse().find(([n]) => n > level);
  return (
    <section className="rc-room" ref={section} aria-label="Rewards Center">
      <div className="rc-strip">
        <img
          width="48"
          height="48"
          alt=""
          src={assetRoot + (level >= 30 ? 'honor30' : 'medal') + '.webp'}
        />
        <div>
          <strong>
            Level {level} · {rank(level)}
          </strong>
          <progress aria-label="Level Progress" max="100" value={level === 100 ? 100 : xp % 100} />
        </div>
        <span>{xp.toLocaleString()} XP</span>
      </div>
      {hour != null &&
        hour >= 0 &&
        new Date().getHours() >= hour &&
        !pilot.claimed &&
        pilot.eligible !== false && (
          <p role="status">
            {pilot.lane === 'missions'
              ? 'Your Daily Missions Are Waiting.'
              : 'Your Check-In Is Still Available Today.'}
          </p>
        )}
      <div className="rc-grid">
        {tabs.map((t) => (
          <button
            type="button"
            key={t}
            aria-expanded={tab === t}
            onClick={() => select(t === tab ? undefined : t)}
          >
            {t}
          </button>
        ))}
      </div>
      {message}
      {askToShare && (
        <div className="rc-intro" role="group" aria-label="Profile Sharing">
          <span>Show Your Level, Featured Trophies And Badges On Your Profile?</span>
          <button type="button" disabled={saving} onClick={() => save('public', true)}>
            Show Them
          </button>
          <button type="button" disabled={saving} onClick={() => save('public', false)}>
            Keep Private
          </button>
        </div>
      )}
      {!intro && !tab && !askToShare && (
        <div className="rc-intro">
          <span>
            Claim Once A Day. Finish Two Free Missions For A Seal. Keep Every Prize You Earn.
          </span>
          <button type="button" disabled={saving} onClick={() => save('intro', true)}>
            Got It
          </button>
        </div>
      )}
      {tab === 'Progress' && (
        <>
          <div className="rc-grid">
            {Object.entries({
              'Best Streak': stats.best,
              'Check-Ins': stats.checkins,
              'Mission Days': stats.missions,
              Trophies: stats.trophies,
              'Diamonds This Month': stats.month,
              'Total Diamonds Earned': stats.diamonds,
            }).map(([name, n]) => (
              <div className="arena-meter" key={name}>
                <b>{n.toLocaleString()}</b>
                <br />
                {name}
              </div>
            ))}
          </div>
          <p>
            {next
              ? next[1] +
                ' At Level ' +
                next[0] +
                ' · ' +
                (100 - (xp % 100)) +
                ' XP To Your Next Level.'
              : 'Top Rank Reached.'}
          </p>
          <p>
            Each Check-In Earns 10 XP, Each Mission Reward Day 20 XP And Each Trophy 50 XP. Every
            100 XP Unlocks A Level. XP Has No Cash Value.
          </p>
          <Link to={withClubContext('/achievements', club)}>Open Trophy Room ›</Link>
        </>
      )}
      {tab === 'Collection' && (
        <CollectionStudio member={member} pilot={pilot} onRefresh={refresh} />
      )}
      {tab === 'History' && <Archive member={member} catalog={catalog} />}
      {tab === 'Settings' && (
        <>
          <label>
            Language{' '}
            <select
              value={rewardLocale()}
              onChange={(e) => setLocale(e.target.value === 'es' ? 'es' : 'en')}
            >
              {rewardLanguages.map(([code, name]) => (
                <option key={code} value={code} lang={code}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          {(['compact', 'quiet', 'large'] as const).map((key, i) => (
            <label key={key}>
              <input
                type="checkbox"
                checked={!!data.prefs[key]}
                disabled={saving}
                onChange={(e) => save(key, e.target.checked)}
              />{' '}
              {['Compact Layout', 'Reduce Motion', 'Larger Text'][i]}
            </label>
          ))}
          <label>
            On-Page Reminder · Local Time{' '}
            <select
              value={hour ?? -1}
              disabled={saving}
              onChange={(e) => save('hour', Number(e.target.value))}
            >
              <option value={-1}>Off</option>
              {Array.from({ length: 24 }, (_, i) => (
                <option key={i} value={i}>
                  {String(i).padStart(2, '0')}:00
                </option>
              ))}
            </select>
          </label>
          <RewardReminders member={member} />
          <button
            type="button"
            disabled={saving}
            onClick={() => {
              save('intro', false);
              select(undefined);
            }}
          >
            Show Guide
          </button>
        </>
      )}
    </section>
  );
}
