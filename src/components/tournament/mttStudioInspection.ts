import type { BrandingItem } from '../../services/mttBranding';
import { featuredObjects } from './mttObjects';
import { totalBuyIn } from '../../utils/buyIn';
import { artworkImage, mttTitle, MTT_THEMES, resolveMttTheme } from './MttArtwork';

export const key = (row: BrandingItem) => row.kind + ':' + row.id;
const price = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;
export function studioEvent(
  row: BrandingItem,
  club_id: string,
  art = row.art,
  union_id?: string | null
) {
  const priced = price(row.buyInAmount) && (row.kind === 'schedule' || price(row.buyInFee));
  return {
    ...row,
    club_id,
    union_id,
    is_private: row.isPrivate,
    mtt_artwork: art,
    buy_in_amount: priced ? row.buyInAmount : undefined,
    buy_in_fee: row.buyInFee,
    guaranteed_prize: row.guaranteedPrize,
    game_type: row.gameType,
    variant: row.satelliteLink ? 'satellite' : undefined,
    start_time: row.startTime,
  };
}

type Asset = { role: string; src: string | null };
export function cardAssets(row: BrandingItem, clubId: string) {
  const event = studioEvent(row, clubId);
  const art = row.art;
  const theme = resolveMttTheme(event);
  const assets: Asset[] = [
    { role: 'Artwork', src: art.imageUrl ? artworkImage(event, art.imageUrl) : theme.src },
  ];
  if (art.sponsorUrl) assets.push({ role: 'Sponsor', src: artworkImage(event, art.sponsorUrl) });
  if (art.logoUrl) assets.push({ role: 'Logo', src: artworkImage(event, art.logoUrl) });
  if (art.feature)
    assets.push({ role: 'Medallion', src: featuredObjects[art.feature - 1] ?? null });
  return assets;
}

function terms(row: BrandingItem, clubId: string, unionId?: string | null) {
  const warnings: string[] = [];
  const event = studioEvent(row, clubId, row.art, unionId);
  const title = mttTitle(event);
  const guarantee = row.guaranteedPrize;
  if (row.satelliteLink === 'review') warnings.push('Check Satellite Destination And Start Time');
  if (row.satelliteLink === 'conflict') warnings.push('Conflicting Satellite Destinations');
  if (!row.name.trim()) warnings.push('Missing Name');
  if (title.length > 42 || /\S{23}/.test(title)) warnings.push('Review Long Title On Mobile');
  if (!price(guarantee)) warnings.push('Check Guarantee Setting');
  const amount =
    title.match(/(?:^|[\s$])([\d,]+(?:\.\d+)?)\s*([km])?\s*(?:gtd|guarantee(?:d)?)\b/i) ??
    title.match(/(?:^|[\s$])([\d,]+(?:\.\d+)?)\s*([km])(?:\s*\([^)]+\))?$/i);
  if (amount && price(guarantee)) {
    const scale = amount[2]?.toLowerCase();
    if (
      Number(amount[1].replace(/,/g, '')) * (scale === 'm' ? 1e6 : scale === 'k' ? 1e3 : 1) !==
      guarantee
    )
      warnings.push('Check Title Amount');
  }
  if (!price(row.buyInAmount) || (row.kind === 'event' && !price(row.buyInFee)))
    warnings.push('Check Entry And Fee');
  else if (row.kind === 'event') {
    const cost = totalBuyIn(row.buyInAmount, row.buyInFee, event);
    // The following figure may be a guarantee ("35 Chip Buy-In 50,000 GTD").
    const advertised =
      title.match(/(?:^|[\s$])([\d,]+(?:\.\d+)?)\s*(?:chips?\s+)?(?:buy[ -]?in|entry)\b/i)?.[1] ??
      title.match(
        /\b(?:buy[ -]?in|entry)\s*[:=-]?\s*\$?([\d,]+(?:\.\d+)?)(?![\d,.]|\s*(?:[km]\b|gtd|guarantee))/i
      )?.[1];
    if (
      (advertised && Number(advertised.replace(/,/g, '')) !== cost) ||
      (cost > 0 && /\bfree[ -]?(?:roll|buy|entry)\b/i.test(title))
    )
      warnings.push('Check Advertised Buy-In');
  }
  const game = row.gameType?.trim();
  if (!game) warnings.push('Missing Game Type');
  else {
    const omaha = /plo|omaha/i.test(game),
      holdem = /nlh|hold.?em/i.test(game);
    if (
      (omaha && /\b(?:nlh|hold.?em)\b/i.test(row.name)) ||
      (holdem && /\b(?:plo[4568]?|omaha)\b/i.test(row.name))
    )
      warnings.push('Title And Game Differ');
    if (holdem && !row.art.imageUrl && resolveMttTheme(event).category === 'Omaha')
      warnings.push('Review Omaha Graphic');
  }
  if (row.art.theme && !MTT_THEMES.some((t) => t.id === row.art.theme))
    warnings.push('Unknown Theme · Fallback Shown');
  if (row.kind === 'event' && (!row.startTime || !Number.isFinite(Date.parse(row.startTime))))
    warnings.push('Check Start Time');
  if (row.kind === 'schedule') {
    if (!row.active) warnings.push('Paused');
    if (
      !row.daysOfWeek?.length ||
      row.daysOfWeek.some((d) => !Number.isInteger(d) || d < 0 || d > 6)
    )
      warnings.push('Check Schedule Days');
    if (!row.wallTimes?.length && !row.intervalMinutes) warnings.push('Missing Start Times');
    if (
      row.wallTimes?.some((t) => !/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(t)) ||
      (row.intervalMinutes != null &&
        (!Number.isInteger(row.intervalMinutes) ||
          row.intervalMinutes < 5 ||
          row.intervalMinutes > 1440))
    )
      warnings.push('Check Schedule Times');
    try {
      if (!row.timeZone) throw Error();
      new Intl.DateTimeFormat('en', { timeZone: row.timeZone });
    } catch {
      warnings.push('Check Schedule Zone');
    }
  }
  return warnings;
}

export function studioIssues(items: BrandingItem[], clubId = '', unionId?: string | null) {
  const concerns = new Map<string, string[]>(),
    slots = new Map<string, string>(),
    images = new Map<string, string>();
  function flag(k: string, text: string) {
    const prior = concerns.get(k) ?? [];
    if (!prior.includes(text)) concerns.set(k, [...prior, text]);
  }
  function duplicate(map: Map<string, string>, value: string, k: string, label: string) {
    const other = map.get(value);
    if (other) {
      flag(other, label);
      flag(k, label);
    }
    map.set(value, k);
  }
  for (const row of items) {
    const k = key(row);
    for (const issue of terms(row, clubId, unionId)) flag(k, issue);
    const assets = cardAssets(row, clubId);
    for (const { src, role } of assets) if (!src) flag(k, role + ' Unavailable · Check Source');
    const image = assets[0].src;
    if (image) duplicate(images, image, k, 'Shared Image');
    const name = row.name.toLowerCase().trim().replace(/\s+/g, ' ');
    if (row.kind === 'event' && row.startTime && Number.isFinite(Date.parse(row.startTime)))
      duplicate(slots, JSON.stringify([name, Date.parse(row.startTime)]), k, 'Same Name And Time');
    if (row.kind === 'schedule' && row.active) {
      for (const day of row.daysOfWeek ?? [])
        for (const time of row.wallTimes ?? [])
          duplicate(
            slots,
            JSON.stringify([name, row.timeZone, day, time.replace(/^(\d\d:\d\d):00$/, '$1')]),
            k,
            'Same Name And Time'
          );
    }
  }
  return concerns;
}
