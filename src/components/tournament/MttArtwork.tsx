import { DEFAULT_SUPABASE_ORIGIN } from '../../lib/storageUrl';
import { useState, type ReactNode } from 'react';
import { totalBuyIn } from '../../utils/buyIn';
import { gameTypeLabel } from '../../utils/handFormat';
import './MttArtwork.css';

import art0 from './mtt-art/00.webp';
import art1 from './mtt-art/01.webp';
import art2 from './mtt-art/02.webp';
import art3 from './mtt-art/03.webp';
import art4 from './mtt-art/04.webp';
import art5 from './mtt-art/05.webp';
import art6 from './mtt-art/06.webp';
import art7 from './mtt-art/07.webp';
import art8 from './mtt-art/08.webp';
import art9 from './mtt-art/09.webp';
import art10 from './mtt-art/10.webp';
import art11 from './mtt-art/11.webp';
import art12 from './mtt-art/12.webp';
import art13 from './mtt-art/13.webp';
import art14 from './mtt-art/14.webp';
import art15 from './mtt-art/15.webp';
import art16 from './mtt-art/16.webp';
import art17 from './mtt-art/17.webp';
import art18 from './mtt-art/18.webp';
import art19 from './mtt-art/19.webp';
import art20 from './mtt-art/20.webp';
import art21 from './mtt-art/21.webp';
import art22 from './mtt-art/22.webp';
import art23 from './mtt-art/23.webp';

export const MTT_THEMES = [
  { id: 'nightly', name: 'Night skyline', src: art0 },
  { id: 'mystery', name: 'Mystery vault', src: art1 },
  { id: 'major', name: 'Royal lion', src: art2 },
  { id: 'deep', name: 'Deep stack', src: art3 },
  { id: 'bounty', name: 'Knockout belt', src: art4 },
  { id: 'free', name: 'Emerald treasure', src: art5 },
  { id: 'turbo', name: 'Velocity', src: art6 },
  { id: 'champion', name: 'Championship cup', src: art7 },
  { id: 'satellite', name: 'Golden ticket', src: art8 },
  { id: 'freeze', name: 'Glacier', src: art9 },
  { id: 'shark', name: 'Shark strike', src: art10 },
  { id: 'diamond', name: 'High roller', src: art11 },
  { id: 'afternoon-deep-stack', name: 'Rooftop stacks', src: art12 },
  { id: 'afternoon-free-buy', name: 'Island treasure', src: art13 },
  { id: 'dinner-break-plo', name: 'Dinner break', src: art14 },
  { id: 'happy-hour-bounty', name: 'Happy hour', src: art15 },
  { id: 'last-chance-six-card-plo', name: 'Last chance', src: art16 },
  { id: 'lunch-rush', name: 'Lunch express', src: art17 },
  { id: 'midday-free-buy', name: 'Midday gift', src: art18 },
  { id: 'midnight-free-buy', name: 'Midnight gift', src: art19 },
  { id: 'morning-free-buy', name: 'Morning treasure', src: art20 },
  { id: 'prime-time-free-buy', name: 'Prime time', src: art21 },
  { id: 'sunrise-bounty', name: 'Sunrise belt', src: art22 },
  { id: 'wednesday-plo-stack', name: 'Violet stacks', src: art23 },
];
function record(t: unknown): Record<string, unknown> {
  return t && typeof t === 'object' ? (t as Record<string, unknown>) : {};
}
function design(t: Record<string, unknown>) {
  return record(t.mtt_artwork ?? t.mttArtwork);
}
export function resolveMttTheme(tournament: unknown) {
  const t = record(tournament);
  const selected = MTT_THEMES.find((a) => a.id === design(t).theme);
  if (selected) return selected;
  const name = String(t.name ?? '').toLowerCase();
  const kind = [
    name,
    t.type,
    t.format_contract,
    t.tournament_type,
    t.variant,
    t.game_type,
    t.gameType,
  ]
    .join(' ')
    .toLowerCase();
  const byId = (id: string) => MTT_THEMES.find((a) => a.id === id);
  const special = byId(name.split(' (')[0].trim().replace(/ +/g, '-'));
  if (special) return special;
  if (name.startsWith('monday knockout')) return MTT_THEMES[10];
  if (name.startsWith('sunday deep stack satellite 30')) return MTT_THEMES[7];
  if (t.satellite_target_id || kind.includes('satellite')) return MTT_THEMES[8];
  if (t.is_mystery_bounty || t.isMysteryBounty || kind.includes('mystery')) return MTT_THEMES[1];
  if (t.isPko || t.isBounty || t.is_pko || t.is_bounty || /knockout|bounty|\bpko\b/.test(kind))
    return MTT_THEMES[4];
  if (/nightly|midnight/.test(name)) return MTT_THEMES[0];
  if (/sunday|major/.test(name)) return MTT_THEMES[2];
  if (/free[ -]?(roll|buy)/.test(kind) || t.free_buy) return MTT_THEMES[5];
  if (/freeze/.test(kind)) return MTT_THEMES[9];
  if (t.isTurbo || t.is_turbo || /turbo|rush|hyper/.test(kind)) return MTT_THEMES[6];
  if (/deep|stack/.test(kind)) return MTT_THEMES[3];
  if (/high roller|diamond/.test(kind)) return MTT_THEMES[11];
  if (/champion|cup|final/.test(kind)) return MTT_THEMES[7];
  if (/shark|plo|omaha/.test(kind)) return MTT_THEMES[10];
  const hash = Array.from(name).reduce((n, c) => (Math.imul(n, 31) + c.charCodeAt(0)) >>> 0, 0);
  return MTT_THEMES[[0, 2, 3, 7, 10, 11][hash % 6]];
}
const fmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
export function mttTitle(tournament: unknown) {
  const t = record(tournament),
    amount = Number(t.guaranteed_prize ?? t.guaranteedPrize);
  const title =
    String(t.name ?? '')
      .trim()
      .replace(/\s+\((NLH|PLO[4568]?)\)$/i, '') || 'Tournament';
  if (!design(t).includeGuarantee || !Number.isFinite(amount) || !(amount > 0)) return title;
  const suffix = amount % 1000 === 0 ? fmt.format(amount / 1000) + 'K' : fmt.format(amount);
  return (
    title.replace(
      /(?:\s+-)?\s+[\d,.]+(?:[km](?:\s*(?:gtd|guaranteed))?|\s*(?:gtd|guaranteed))$/i,
      ''
    ) +
    ' ' +
    suffix
  );
}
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
  const custom = design(t).imageUrl;
  const [failed, setFailed] = useState<string[]>([]);
  const club = t.club_id ?? t.clubId;
  const url =
    typeof custom === 'string' &&
    custom ===
      DEFAULT_SUPABASE_ORIGIN +
        '/storage/v1/object/public/club-assets/club-cards/' +
        custom.split('/').pop() &&
    /^[a-f0-9-]{36}-banner-[a-f0-9-]{36}\.(webp|jpg|png)$/.test(custom.split('/').pop() ?? '') &&
    (!club || custom.endsWith('/' + club + '-banner-' + custom.split('-banner-').pop())) &&
    !failed.includes(custom)
      ? custom
      : theme.src;
  const guarantee = Number(t.guaranteed_prize ?? t.guaranteedPrize);
  const game = gameTypeLabel(String(t.game_type ?? t.gameType ?? ''));
  const base = t.buy_in_amount ?? t.buy_in;
  const cost =
    base == null ? Number(t.buyIn) : totalBuyIn(Number(base), Number(t.buy_in_fee ?? 0), t);
  const line = [
    game,
    variant === 'card' && Number.isFinite(cost) && cost >= 0
      ? cost === 0
        ? '0 Chips'
        : fmt.format(cost) + ' Chips'
      : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <span className={'mtt-scene mtt-scene--' + variant} data-theme={theme.id}>
      {url && !failed.includes(url) && (
        <img
          key={url}
          src={url}
          alt=""
          loading={variant === 'card' ? 'lazy' : 'eager'}
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed((prev) => [...prev, url])}
        />
      )}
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
