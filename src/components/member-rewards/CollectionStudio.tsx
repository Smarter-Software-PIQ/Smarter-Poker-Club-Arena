/** @jsxImportSource ../../lib/rewardText */
import { useEffect, useState, useRef } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { supabase } from '../../lib/supabase';
import { readClubContextParam, withClubContext } from '../../utils/clubScopedPath';
import { assetRoot, readCatalog, rewardsRpc, type Award, type Pilot } from './memberRewards';
import { StudyTool } from './StudyTool';
import { notifyRewardAppearanceChanged } from './useRewardAppearance';
import './CollectionStudio.css';

type Props = { member: string; pilot: Pilot; onRefresh: () => void };
type Studio = {
  favorites: string[];
  presets: Record<string, string[]>;
  slots: Record<string, string>;
  features: Record<string, { left: number; ends: string | null; feature: string }>;
  month: string[];
  credits: number;
  token: string | null;
  exchange: string[];
  history: { source_key: string; item: string | null; created_at: string }[];
  chest: { key: string; day: number; date: string; options: string[] } | null;
  received?: string;
};

async function request(member: string, action = 'status', key = '', id = ''): Promise<Studio> {
  const {
    data: { session },
    error,
  } = await supabase.auth.getSession();
  if (error || !session || session.user.id !== member)
    throw new Error('Sign In Again To View Your Collection');
  const result = await supabase
    .rpc('sp_reward_collection', {
      p_action: action,
      p_key: key,
      p_item: id,
    })
    .setHeader('Authorization', 'Bearer ' + session.access_token);
  if (result.error) throw new Error('Could Not Confirm Your Collection. Refresh To Check.');
  if (result.data?.error === 'preset_expired')
    throw new Error('A Trial Ended. Save A New Look Before Applying.');
  if (result.data?.error === 'nothing_equipped')
    throw new Error('Equip An Item Before Saving A Look.');
  if (!Array.isArray(result.data?.month))
    throw new Error('Collection Changed Or Unavailable. Refresh To Check.');
  return result.data;
}

export function CollectionStudio(props: Props) {
  return <Collection key={props.member} {...props} />;
}
export function CollectionMilestone(props: Props) {
  return <Collection key={props.member} {...props} compact />;
}

function Collection({ member, pilot, onRefresh, compact }: Props & { compact?: boolean }) {
  const club = readClubContextParam(useLocation().search);
  const [studio, setStudio] = useState<Studio>();
  const [art, setArt] = useState<Award[]>([]);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [filter, setFilter] = useState('Owned');
  const panel = useRef<HTMLElement>(null);
  const [preview, setPreview] = useState('');
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [now, setNow] = useState(Date.now);
  const locked = useRef(false);
  const generation = useRef(0);
  const item = (id: string) => art.find((a) => a.id === id);
  const label = (id: string) => item(id)?.label || id;
  const selected = item(preview);
  const held = new Set(pilot.owned);
  const entitlements = pilot.entitlements ?? [];
  function deadline(id: string) {
    const entry = entitlements.find((e) => e.item === id);
    return entry?.expiresAt || entry?.activateBy || null;
  }
  function expired(id: string) {
    const ends = deadline(id);
    return Boolean(ends && Date.parse(ends) <= now);
  }
  function equipped(id: string) {
    return !expired(id) && pilot.equipped?.some((e) => e.item === id);
  }
  useEffect(() => {
    if (preview) panel.current?.scrollIntoView?.({ block: 'nearest' });
  }, [preview]);
  useEffect(() => {
    const requests = generation;
    const seq = ++requests.current;
    setError('');
    Promise.all([request(member), readCatalog()])
      .then(([data, catalog]) => {
        if (seq !== generation.current) return;
        setStudio(data);
        setArt(catalog.index);
        setNow(Date.now());
      })
      .catch((cause: Error) => {
        if (seq === generation.current) setError(cause.message);
      });
    return () => {
      requests.current++;
    };
  }, [member, pilot, reload]);
  useEffect(() => {
    const ends = [
      ...(pilot.entitlements || []).map((e) => e.expiresAt || e.activateBy),
      ...Object.values(studio?.features || {}).map((e) => e.ends),
    ]
      .map((e) => Date.parse(e || ''))
      .filter((t) => t > now);
    if (!ends.length) return;
    const timer = window.setTimeout(
      () => {
        setNow(Date.now());
        setReload((v) => v + 1);
      },
      Math.min(2147483647, Math.max(0, Math.min(...ends) - Date.now() + 10))
    );
    return () => window.clearTimeout(timer);
  }, [pilot, studio, now]);

  async function change(action: string, key = '', id = '') {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError('');
    setMessage('');
    const seq = ++generation.current;
    try {
      if (action === 'equip' || action === 'save_note') {
        const result = await rewardsRpc(member, pilot.lane, action, { p_item: id, p_answer: key });
        if (result.program !== 'daily_v1') throw new Error('Collection Unavailable');
        if (action === 'equip' && !result.equipped?.some((e) => e.item === id))
          throw new Error('Could Not Confirm Your Look');
        if (action === 'save_note' && result.notes?.[id] !== key)
          throw new Error('Could Not Confirm Your Note');
      } else {
        const updated = await request(member, action, key, id);
        if (seq === generation.current) {
          setStudio(updated);
          if (updated.received) {
            setMessage(
              'Received ' +
                (updated.received === 'credit' ? '1 Collection Credit' : label(updated.received))
            );
            if (updated.received !== 'credit') setPreview(updated.received);
          } else if (action === 'save') setMessage('Look ' + key + ' Saved');
        }
      }
      if (['equip', 'unequip', 'apply'].includes(action)) notifyRewardAppearanceChanged(member);
      if (!['favorite', 'remove', 'save'].includes(action)) onRefresh();
    } catch (cause) {
      if (seq === generation.current)
        setError(cause instanceof Error ? cause.message : 'Refresh To Check Your Collection');
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  const failure = error && (
    <div role="alert">
      {error}{' '}
      <button
        type="button"
        onClick={() => {
          setReload((v) => v + 1);
          onRefresh();
        }}
      >
        Refresh
      </button>
    </div>
  );
  if (!studio)
    return (
      <section className="collection-studio">
        {failure || <p role="status">Loading Collection</p>}
      </section>
    );
  const { chest, favorites, presets, month, features, slots, exchange, credits, token } = studio;
  const disabled = busy || Boolean(error);
  const owned = art.filter((a) => held.has(a.id) || entitlements.some((e) => e.item === a.id));
  const visible = owned.filter((a) => {
    if (filter === 'Favorites') return favorites.includes(a.id);
    if (filter === 'Equipped') return equipped(a.id);
    if (filter === 'Expiring')
      return (!expired(a.id) && deadline(a.id)) || features[a.id]?.left > 0;
    if (filter === 'Expired') return expired(a.id) || features[a.id]?.left === 0;
    return !expired(a.id) && features[a.id]?.left !== 0;
  });
  const picture = (id: string) => {
    const award = item(id);
    return award && <img loading="lazy" src={assetRoot + award.art + '.webp'} alt="" />;
  };
  const tile = (id: string) => (
    <button type="button" key={id} aria-pressed={preview === id} onClick={() => setPreview(id)}>
      {picture(id)}
      {label(id)}
      <small>
        {equipped(id) ? 'Equipped' : expired(id) ? 'Expired' : held.has(id) ? 'Owned' : 'Preview'}
      </small>
    </button>
  );
  const favorite = favorites.includes(preview);
  const end = deadline(preview);
  const feature = features[preview];
  const equippedItems = (pilot.equipped || []).filter((e) => !expired(e.item));
  const previous = studio.history.find((r) => r.source_key.startsWith('day:'));
  // Each piece carries its set's name: "North Star Badge" belongs to North Star.
  const theme = /^cosmetic-m\d{4}-/.test(month[0] ?? '')
    ? label(month[0]).replace(/ (Card Back|Frame|Badge|Pin)$/, '')
    : '';
  const milestone = (
    <>
      {failure}
      {message && <p role="status">{message}</p>}
      {chest ? (
        <section>
          <h3>Day {1 + ((chest.day - 1) % 30)} · Choose Your Chest Reward</h3>
          <p>Earned {chest.date} · Your Daily Prize Is Already Yours</p>
          {chest.options.length ? (
            <>
              <div className="cs-grid">
                {chest.options.map((id) => (
                  <button
                    type="button"
                    key={id}
                    disabled={disabled}
                    onClick={() => change('choose', chest.key, id)}
                  >
                    {picture(id)}Choose {label(id)}
                  </button>
                ))}
              </div>
              <button
                type="button"
                disabled={disabled}
                onClick={() => change('choose', chest.key, 'surprise')}
              >
                Surprise Me · 1 In {chest.options.length} For Each Item
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={disabled}
              onClick={() => change('choose', chest.key, 'credit')}
            >
              Set Complete · Collect 1 Credit
            </button>
          )}
        </section>
      ) : (
        compact &&
        !message &&
        previous && (
          <p>Chest Claimed · {previous.item ? label(previous.item) : '1 Collection Credit'}</p>
        )
      )}
    </>
  );
  if (compact) return <div className="collection-studio">{milestone}</div>;
  return (
    <div className="collection-studio">
      {milestone}
      <section>
        <h3>
          {[theme, 'Monthly Set'].filter(Boolean).join(' ')} ·{' '}
          {month.filter((id) => held.has(id)).length} / {month.length}
        </h3>
        <p>
          Choose A Missing Piece On Days 3, 7, 14, 21, 28 And 30. Complete This Set For A Bonus
          Credit To Spend This Month.
        </p>
        <div className="cs-grid">{month.map(tile)}</div>
      </section>
      {selected && (
        <section ref={panel} className="cs-preview" aria-label="Preview Studio">
          <h3>{selected.label}</h3>
          <div className="cs-look">
            {equippedItems
              .filter((e) => e.catalogSlot !== slots[preview])
              .map((e) => (
                <span title={label(e.item)} key={e.item}>
                  {picture(e.item)}
                </span>
              ))}
            {picture(preview)}
          </div>
          <p>{selected.desc}</p>
          {end && (
            <p>
              {expired(preview)
                ? 'Expired'
                : entitlements.find((e) => e.item === preview)?.expiresAt
                  ? 'Ends'
                  : 'Activate By'}{' '}
              {new Date(end).toLocaleString()}
            </p>
          )}
          {feature && (
            <p>
              {feature.left} {feature.feature === 'time_bank_seconds' ? 'Seconds' : 'Uses'} Left
              Across Daily Rewards{' '}
              {feature.ends && '· Next Expiry ' + new Date(feature.ends).toLocaleString()}
            </p>
          )}
          {held.has(preview) && (
            <>
              <button
                type="button"
                aria-pressed={favorite}
                disabled={disabled}
                onClick={() => change(favorite ? 'remove' : 'favorite', '', preview)}
              >
                {favorite ? 'Remove Favorite' : 'Add Favorite'}
              </button>
              {slots[preview] && !expired(preview) && (
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => change(equipped(preview) ? 'unequip' : 'equip', '', preview)}
                >
                  {equipped(preview) ? 'Unequip' : end ? 'Equip Trial' : 'Equip'}
                </button>
              )}
              {!slots[preview] && (
                <StudyTool
                  key={preview}
                  item={selected}
                  state={pilot}
                  busy={disabled}
                  save={(text) => void change('save_note', text, preview)}
                  equip={() => void change('equip', '', preview)}
                />
              )}
              {slots[preview] === 'layout' && (
                <Link className="mr-link" to={withClubContext('/hand-history', club)}>
                  Open Hand History
                </Link>
              )}
              {(feature?.left > 0 || ['deck', 'dealer', 'felt'].includes(slots[preview])) && (
                <Link className="mr-link" to={club ? '/clubs/' + encodeURIComponent(club) : '/'}>
                  Find A Table
                </Link>
              )}
            </>
          )}
          {token && exchange.includes(preview) && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => change('exchange', token, preview)}
            >
              Unlock For 1 Collection Credit
            </button>
          )}
          <button type="button" onClick={() => setPreview('')}>
            Close Preview
          </button>
        </section>
      )}
      <section>
        <h3>My Looks</h3>
        <p>
          {equippedItems.map((e) => label(e.item)).join(' · ') ||
            'Equip Items To Save Your First Look'}
        </p>
        {['1', '2', '3'].map((k) => (
          <div key={k} className="cs-preset">
            <span>
              {k} · {presets[k]?.map(label).join(', ') || 'Empty'}
            </span>
            <button
              type="button"
              disabled={disabled || !equippedItems.length}
              onClick={() => change('save', k)}
            >
              {presets[k] ? 'Replace' : 'Save'}
            </button>
            <button
              type="button"
              disabled={disabled || !presets[k]}
              onClick={() => change('apply', k)}
            >
              Apply
            </button>
          </div>
        ))}
      </section>
      <section>
        <h3>Inventory</h3>
        <div className="cs-tabs">
          {['Owned', 'Favorites', 'Equipped', 'Expiring', 'Expired'].map((k) => (
            <button type="button" key={k} aria-pressed={filter === k} onClick={() => setFilter(k)}>
              {k}
            </button>
          ))}
        </div>
        <div className="cs-grid">{visible.map((a) => tile(a.id))}</div>
        {!visible.length && <p>No Items Here Yet</p>}
      </section>
      <section>
        <h3>Collection Credits · {credits}</h3>
        <p>
          Duplicate Permanent Cosmetics And Cabinet Displays Earn 1 Credit Each. Use Credits Only
          For Missing Items.
        </p>
        {token &&
          (exchange.length ? (
            <div className="cs-grid">{exchange.map(tile)}</div>
          ) : (
            <p>All Available Items Collected</p>
          ))}
        <details>
          <summary>Recent Collection Receipts</summary>
          {studio.history.map((r) => (
            <p key={r.source_key}>
              {new Date(r.created_at).toLocaleDateString()} ·{' '}
              {r.source_key.startsWith('day:') ? 'Chest' : 'Exchange'} ·{' '}
              {r.item ? label(r.item) : '1 Credit'}
            </p>
          ))}
          {!studio.history.length && <p>No Collection Receipts Yet</p>}
        </details>
      </section>
    </div>
  );
}
