import { DEFAULT_SUPABASE_ORIGIN } from '../../lib/storageUrl';
import { useState, type ReactNode } from 'react';
import { totalBuyIn } from '../../utils/buyIn';
import { gameTypeLabel } from '../../utils/handFormat';
import './MttArtwork.css';

const files = import.meta.glob('./mtt-art/*.webp', { eager: true, import: 'default' }) as Record<
  string,
  string
>;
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
export const MTT_THEMES = themes.map(([id, name], i) => ({
  id,
  name,
  src: files['./mtt-art/' + String(i).padStart(2, '0') + '.webp'],
}));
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
