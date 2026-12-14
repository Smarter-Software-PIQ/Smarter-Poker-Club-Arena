import { useAuthUser } from './useAuthUser';
import { useBlueButtonsEnabled } from './useTableButtonStyle';

/**
 * The tag-last-hand tile (Dan 2026-12-13: "YOU NEED TO CREATE THE TAG HAND ICON
 * TO LOOK AND FEEL LIKE THE PREVOIUS HANDS ICON"). Painted on the previous-hand
 * tile's own frame and face, in the same black and blue masters, with a ribbon
 * in the same brushed metal as the cards. `saved` lights the ribbon's star.
 */
export function useTagHandIcon(saved = false): string {
  const { user } = useAuthUser();
  const color = useBlueButtonsEnabled(user?.id) ? 'blue' : 'black';
  return `${import.meta.env.BASE_URL}assets/club-buttons/tag-hand-${saved ? 'saved-' : ''}${color}-v1.webp`;
}
