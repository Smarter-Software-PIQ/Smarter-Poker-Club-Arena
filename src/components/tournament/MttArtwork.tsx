import { featuredObjects } from './mttObjects';
import { tournamentRowUnitCents } from './details/types';
import { moneyWordAtUnit, cutNumberFormat } from '../../utils/format';
import { artworkDraft } from '../../lib/mttArtworkDraft';
import {
  automaticMotion,
  motionLayers,
  categories,
  sceneStyle,
  themedCategory,
  eventClock,
  sceneSeed,
} from './mttStyles';
import { mttTitle } from '../../utils/mttTitle';
export { mttTitle };
import { DEFAULT_SUPABASE_ORIGIN } from '../../lib/storageUrl';
import { useState, useEffect, useRef, type ReactNode } from 'react';
import { totalBuyIn } from '../../utils/buyIn';
import { gameTypeLabel } from '../../utils/handFormat';
import './MttArtwork.css';

import dailyMysteryScene from './mtt-art/daily-100-chip-mystery-bounty.webp';
import { signatureScenes, libraryScenes } from './mttScenes';

const dailyMystery = {
  id: 'daily-100-chip-mystery-bounty',
  name: '25 Chip Mystery Bounty',
  category: 'Signature',
  src: dailyMysteryScene,
};
const themes = [
  ['nightly', 'Night skyline'],
  ['mystery', 'Mystery vault'],
  ['major', 'Royal lion'],
  ['deep', 'Deep stack'],
  ['bounty', 'Knockout belt'],
  ['free', 'Emerald treasure'],
  ['turbo', 'Velocity'],
  ['champion', 'Championship cup'],
  ['satellite', 'Golden ticket'],
  ['freeze', 'Glacier'],
  ['shark', 'Shark strike'],
  ['diamond', 'High roller'],
  ['afternoon-deep-stack', 'Rooftop stacks'],
  ['afternoon-free-buy', 'Island treasure'],
  ['dinner-break-plo', 'Dinner break'],
  ['happy-hour-bounty', 'Happy hour'],
  ['last-chance-six-card-plo', 'Last chance'],
  ['lunch-rush', 'Lunch express'],
  ['midday-free-buy', 'Midday gift'],
  ['midnight-free-buy', 'Midnight gift'],
  ['morning-free-buy', 'Morning treasure'],
  ['prime-time-free-buy', 'Prime time'],
  ['sunrise-bounty', 'Sunrise belt'],
  ['wednesday-plo-stack', 'Violet stacks'],
];
const library = categories
  .map((category, i) => {
    const id = 'library-' + String(i + 1).padStart(3, '0');
    return {
      category,
      id,
      name:
        category +
        ' ' +
        String(categories.slice(0, i + 1).filter((x) => x === category).length).padStart(2, '0'),
      src: libraryScenes[i],
    };
  })
  .filter((x) => x.src);
export const MTT_THEMES = [
  ...themes.map(([id, name], i) => ({
    id,
    name,
    category: 'Signature',
    src: signatureScenes[i],
  })),
  ...library,
];
const indexed = new Map(MTT_THEMES.map((item) => [item.id, item]));
const buckets = new Map(
  [...new Set(categories)].map((k) => [k, library.filter((item) => item.category === k)])
);
function record(t: unknown): Record<string, unknown> {
  return t && typeof t === 'object' ? (t as Record<string, unknown>) : {};
}
const seriesArt: Record<string, number> = {
  'night owl special': 21,
  'thursday night pko': 61,
  'late night pko': 62,
  'six-card feature': 121,
  'five-card bounty': 63,
  'omaha thursday opener': 122,
  'union grand championship': 43,
  'evening mystery bounty': 46,
  'afternoon mystery bounty': 47,
  'five-card reload': 131,
  'union pko afternoon': 64,
  'afternoon bounty': 65,
  'midday turbo': 81,
  'union morning classic': 3,
  'brunch special pko': 66,
  'mid-morning turbo': 82,
  'morning grinder': 123,
  'fixed limit omaha hi-lo freezeout': 124,
  'plo8 morning stack': 125,
  'fixed limit hold’em freezeout': 4,
  "fixed limit hold'em freezeout": 4,
  'six-card plo last chance': 126,
  'midweek mystery': 48,
  'wednesday feature': 5,
  'midweek bounty': 67,
  'wednesday reload': 132,
  'last chance six card plo': 127,
};
export function resolveMttTheme(tournament: unknown) {
  const t = record(tournament),
    art = artworkDraft(t.mtt_artwork ?? t.mttArtwork);
  const selected = indexed.get(art.theme ?? '');
  const date = eventClock(t);
  if (selected && (!date || !art.rotation || art.rotation === 'fixed')) return selected;
  const name = String(t.name ?? '')
    .trim()
    .toLowerCase();
  const special = indexed.get(name.split(' (')[0].trim().replace(/ +/g, '-'));
  if (!art.rotation || art.rotation === 'fixed') {
    if (special) return special;
    if (/^(?:25|100) chip mystery bounty(?: - 20k gtd)?(?: \(nlh\))?$/.test(name))
      return dailyMystery;
    if (name.startsWith('monday knockout')) return MTT_THEMES[10];
    if (name.startsWith('nightly ')) return MTT_THEMES[0];
    if (/^sunday 10k rebuy \+ add-on(?: \(nlh\))?$/.test(name)) return indexed.get('library-137')!;
    if (name.startsWith('sunday ') && !name.includes('satellite')) return MTT_THEMES[2];
    if (name.startsWith('40 chip bounty freezeout')) return MTT_THEMES[4];
  }
  const family =
    selected && selected.category !== 'Signature' ? selected.category : themedCategory(t);
  const pool = buckets.get(family);
  if (!pool?.length) return selected ?? special ?? MTT_THEMES[sceneSeed(name) % themes.length];
  const key = art.theme ?? name;
  // A series keeps its identity, but independent series should not share a scene.
  const signature = seriesArt[name.split(' (')[0].trim()];
  if (signature && !art.rotation && !selected) return library[signature - 1] ?? MTT_THEMES[0];
  const slot =
    art.rotation === 'day' && date
      ? date.getUTCDay()
      : art.rotation === 'season' && date
        ? date.getUTCMonth()
        : sceneSeed(date?.toISOString().slice(0, 16) ?? String(t.id ?? name));
  return pool[(sceneSeed(key) + slot) % pool.length];
}
export function artworkImage(t: Record<string, unknown>, src: unknown) {
  const club = t.club_id ?? t.clubId;
  if (typeof src !== 'string' || typeof club !== 'string' || !/^[a-f0-9-]{36}$/.test(club))
    return null;
  const prefix =
    DEFAULT_SUPABASE_ORIGIN +
    '/storage/v1/object/public/club-assets/club-cards/' +
    club +
    '-banner-';
  return src.startsWith(prefix) &&
    /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}\.(webp|jpg|png)$/.test(src.slice(prefix.length))
    ? src
    : null;
}
/** The picture an event draws first: its club's own, else its theme's. */
export function mttArtworkPicture(tournament: unknown): string {
  const t = record(tournament);
  const art = artworkDraft(t.mtt_artwork ?? t.mttArtwork);
  return artworkImage(t, art.imageUrl) ?? resolveMttTheme(t).src;
}
const fmt = cutNumberFormat('en-US', { maximumFractionDigits: 2 });
export function MttArtwork({
  tournament,
  variant,
  children,
}: {
  tournament: unknown;
  children?: ReactNode;
  variant: 'card' | 'details' | 'signup';
}) {
  const t = record(tournament),
    theme = resolveMttTheme(t),
    title = mttTitle(t);
  const art = artworkDraft(t.mtt_artwork ?? t.mttArtwork);
  const feature = art.feature && featuredObjects[art.feature - 1];
  const custom = artworkImage(t, art.imageUrl);
  const [failed, setFailed] = useState<string[]>([]);
  const fail = (src: string) => setFailed((prev) => (prev.includes(src) ? prev : [...prev, src]));
  const url = [custom, theme.src, MTT_THEMES[0].src].find(
    (src): src is string => !!src && !failed.includes(src)
  );
  const ref = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const date = eventClock(t);
  const rawStatus = String(t.status ?? '').toLowerCase();
  const status =
    rawStatus === 'finished'
      ? 'completed'
      : rawStatus === 'canceled'
        ? 'cancelled'
        : t.on_break && ['running', 'late_reg'].includes(rawStatus)
          ? 'break'
          : t.final_table_triggered === true && ['running', 'late_reg'].includes(rawStatus)
            ? 'final_table'
            : rawStatus;
  const motion = ['break', 'cancelled', 'canceled'].includes(status)
    ? 0
    : (art.motion ?? (theme === dailyMystery ? 0 : automaticMotion(status, t)));
  const layers = visible ? motionLayers(motion) : undefined;
  useEffect(() => {
    setVisible(false);
    const el = ref.current;
    if (
      !motion ||
      !el ||
      typeof IntersectionObserver === 'undefined' ||
      navigator.hardwareConcurrency <= 2 ||
      (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData
    )
      return;
    const preference = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    let intersecting = false;
    const update = () => setVisible(intersecting && !preference?.matches && !document.hidden);
    const observer = new IntersectionObserver(([state]) => {
      intersecting = state.isIntersecting;
      update();
    });
    preference?.addEventListener?.('change', update);
    document.addEventListener('visibilitychange', update);
    observer.observe(el);
    return () => {
      preference?.removeEventListener?.('change', update);
      document.removeEventListener('visibilitychange', update);
      observer.disconnect();
    };
  }, [motion]);
  const guarantee = Number(t.guaranteed_prize ?? t.guaranteedPrize);
  const game = gameTypeLabel(String(t.game_type ?? t.gameType ?? ''));
  const base = t.buy_in_amount ?? t.buy_in;
  const cost =
    base == null ? Number(t.buyIn) : totalBuyIn(Number(base), Number(t.buy_in_fee ?? 0), t);
  const unit = 'arena' in t ? moneyWordAtUnit(tournamentRowUnitCents(t)) : 'Entry';
  const line = [
    game,
    variant === 'card' && Number.isFinite(cost) && cost >= 0
      ? cost === 0
        ? 'Free Entry'
        : fmt.format(cost) + ' ' + unit
      : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <span
      className={'mtt-scene mtt-scene--' + variant}
      data-theme={theme.id}
      ref={ref}
      data-stage={status}
      style={sceneStyle(art, date, status)}
      data-motion={layers?.highlight}
      data-frame={art.frame ?? (art.accent ? 1 : undefined)}
      data-light={art.light}
      data-season={art.rotation === 'season' || undefined}
    >
      {(['logoUrl', 'sponsorUrl'] as const).map((field) => {
        const src = artworkImage(t, art[field]);
        return src && !failed.includes(src) ? (
          <span className={'mtt-badge mtt-badge--' + field} key={field}>
            <img
              src={src}
              alt={field === 'logoUrl' ? 'Club Logo' : 'Sponsor Logo'}
              onError={() => fail(src)}
              loading="lazy"
            />
          </span>
        ) : null;
      })}
      {feature && !failed.includes(feature) && (
        <span className="mtt-medallion" aria-hidden="true">
          <img
            alt=""
            src={feature}
            loading={variant === 'card' ? 'lazy' : 'eager'}
            decoding="async"
            onError={() => fail(feature)}
          />
        </span>
      )}
      {url && !failed.includes(url) && (
        <img
          key={url}
          src={url}
          alt=""
          loading={variant === 'card' ? 'lazy' : 'eager'}
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => fail(url)}
        />
      )}
      {layers && <span aria-hidden="true" className="mtt-overlay" data-effect={layers.overlay} />}
      <span className="mtt-scene-copy">
        {children ?? (
          <>
            <strong
              className="mtt-scene-title"
              data-length={title.length > 29 ? 'long' : title.length > 16 ? 'medium' : 'short'}
            >
              {title}
            </strong>
            {variant !== 'signup' && guarantee > 0 && Number.isFinite(guarantee) && (
              <strong className="mtt-scene-gtd">{fmt.format(guarantee)} Guaranteed</strong>
            )}
            {line && <span className="mtt-scene-meta">{line}</span>}
          </>
        )}
      </span>
    </span>
  );
}
