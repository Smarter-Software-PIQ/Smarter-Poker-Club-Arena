import { DEFAULT_SUPABASE_ORIGIN } from '../lib/storageUrl';
import { tournamentInPlay } from './tournamentEntryWindow';

export function activeLobbyTableId(
  status: string,
  entry?: { status: string; table_id: string | null }
) {
  return tournamentInPlay(status) && entry && ['playing', 'registered'].includes(entry.status)
    ? entry.table_id
    : null;
}

// A schema cache refresh can lag behind the deploy. Only a missing artwork
// column warrants a retry without that column. Never retry auth/scope failures.
export function missingMttArtworkColumn(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { code, message } = error as { code?: string; message?: string };
  return (code === '42703' || code === 'PGRST204') && /\bmtt_artwork\b/i.test(message ?? '');
}

export type LobbyLimits = {
  mine: boolean;
  minBuyIn?: string;
  game?: string;
  club?: string;
  speed?: string;
  startsAfter?: string;
  startsBefore?: string;
  reentry?: string;
  maxBuyIn: string;
  minGuarantee: string;
  minStack: string;
};
export const defaultLobbyLimits: LobbyLimits = {
  mine: false,
  maxBuyIn: '',
  minGuarantee: '',
  minStack: '',
};

export function withinLobbyLimits(
  event: {
    isRegistered: boolean | null;
    buyIn: number;
    guaranteedPrize: number;
    startingChips: number;
    gameType?: string;
    clubName?: string;
    unionId?: string | null;
    is_reentry?: boolean | null;
    startTime?: string;
    is_turbo?: boolean | null;
    blind_speed?: string | null;
  },
  limits: LobbyLimits
): boolean {
  const start = Date.parse(event.startTime || '');
  return (
    (!limits.minBuyIn || event.buyIn >= Number(limits.minBuyIn)) &&
    (!limits.game || event.gameType === limits.game) &&
    (!limits.club ||
      (limits.club === 'union'
        ? Boolean(event.unionId)
        : limits.club === 'club'
          ? !event.unionId
          : 'name:' + event.clubName === limits.club)) &&
    (!limits.speed || speedLabel(event) === limits.speed) &&
    (!limits.startsAfter || start >= Date.parse(limits.startsAfter)) &&
    (!limits.startsBefore || start < Date.parse(limits.startsBefore) + 60000) &&
    (!limits.reentry || event.is_reentry === (limits.reentry === 'yes')) &&
    (!limits.mine || event.isRegistered === true) &&
    (!limits.maxBuyIn || event.buyIn <= Number(limits.maxBuyIn)) &&
    (!limits.minGuarantee || event.guaranteedPrize >= Number(limits.minGuarantee)) &&
    (!limits.minStack || event.startingChips >= Number(limits.minStack))
  );
}

export function speedLabel(row: { is_turbo?: boolean | null; blind_speed?: string | null }) {
  return row.blind_speed?.trim().toLowerCase() || (row.is_turbo ? 'turbo' : '');
}

// RFC 5545 folds by UTF-8 octet, not JS string length. Preserve accented
// names while preventing an event name from inserting an extra property.
export function calendarEntry(
  { id, is_private }: { id: string; is_private?: boolean | null },
  title: string,
  start: string,
  reminder: boolean,
  now = new Date(),
  thumbnail?: string | null
) {
  // An imported calendar can be shared. Never include a private or
  // unverified event's name, identifier or alert in the file.
  if (is_private !== false) return null;
  const time = new Date(start);
  if (reminder && time.getTime() - now.getTime() <= 15 * 60_000) return null;
  if (!Number.isFinite(time.getTime()) || time <= now || !/^[a-z\d-]+$/i.test(id)) return null;
  const stamp = (d: Date) =>
    d
      .toISOString()
      .replace(/[-:]/g, '')
      .replace(/\.\d+Z$/, 'Z');
  const escape = (value: string) => value.replace(/\p{Cc}/gu, ' ').replace(/[\\;,]/g, '\\$&');
  const fold = (line: string) => {
    let bytes = 0,
      out = '';
    const encoder = new TextEncoder();
    for (const c of line) {
      const size = encoder.encode(c).length;
      if (bytes + size > 75) {
        out += '\r\n ';
        bytes = 1;
      }
      bytes += size;
      out += c;
    }
    return out;
  };
  const publicBanners =
    DEFAULT_SUPABASE_ORIGIN + '/storage/v1/object/public/club-assets/club-cards/';
  const includeImage =
    thumbnail &&
    (/^https:\/\/smarter\.poker\/hub\/club-arena\/assets\/[a-z0-9_-]+\.webp$/i.test(thumbnail) ||
      (thumbnail.startsWith(publicBanners) &&
        /^[a-f0-9-]{36}-banner-[a-f0-9-]{36}\.(webp|png|jpg)$/.test(
          thumbnail.slice(publicBanners.length)
        )));
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Smarter.Poker//Tournament Lobby//EN',
    'BEGIN:VEVENT',
    'CLASS:PRIVATE',
    'UID:' + id + '@smarter.poker',
    'DTSTAMP:' + stamp(now),
    'DTSTART:' + stamp(time),
    'SUMMARY:' + escape(title),
    'URL:https://smarter.poker/hub/club-arena/tournaments/' + id,
    ...(includeImage ? ['IMAGE;VALUE=URI;DISPLAY=THUMBNAIL:' + thumbnail] : []),
    ...(reminder
      ? [
          'BEGIN:VALARM',
          'ACTION:DISPLAY',
          'DESCRIPTION:' + escape(title),
          'TRIGGER:-PT15M',
          'END:VALARM',
        ]
      : []),
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ]
    .map(fold)
    .join('\r\n');
}
