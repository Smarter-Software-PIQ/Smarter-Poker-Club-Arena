import { artworkDraft } from '../../lib/mttArtworkDraft';
import { getTournamentFormatKind } from '../../utils/tournamentPresentation';
import { artworkImage, resolveMttTheme } from './MttArtwork';

export type ThumbnailEvent = {
  id: string;
  is_private?: boolean | null;
  club_id?: string;
  clubId?: string;
  mtt_artwork?: unknown;
  format_contract?: unknown;
};

export function publicMttThumbnail(event: ThumbnailEvent, calendar = false): string | null {
  if (event.is_private !== false || getTournamentFormatKind(event) !== 'mtt') return null;
  const custom = artworkImage({ ...event }, artworkDraft(event.mtt_artwork).imageUrl);
  if (custom) return custom;
  const scene = resolveMttTheme(event).src;
  if (!calendar) return scene || null;
  // Only a deployed web asset can be opened outside this app. A local
  // development URL or a native app bundle path is not a public calendar image.
  return /^\/hub\/club-arena\/assets\/[a-z0-9_-]+\.webp$/i.test(scene)
    ? 'https://smarter.poker' + scene
    : null;
}
