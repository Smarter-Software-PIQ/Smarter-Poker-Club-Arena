import type { ComponentType } from 'react';
import { reportError } from '../../utils/errorReporter';

/**
 * THE SIGN UP CARD'S ARTWORK IS READY BEFORE THE CARD OPENS (2026-12-24).
 *
 * The card drew its rows, focused Confirm, and then the artwork arrived and
 * pushed Confirm off a laptop screen. Confirm now holds still whatever loads,
 * and this keeps anything from moving at all: the artwork module and its
 * picture are fetched when the player opens an event or presses Register.
 *
 * The catalogue stays out of the initial bundle: it is only ever imported here.
 */
type ArtworkProps = { tournament: unknown; variant: 'signup' };
type ArtworkModule = typeof import('./MttArtwork');

let ready: ComponentType<ArtworkProps> | null = null;
let loading: Promise<ArtworkModule> | null = null;
const pictures = new Set<string>();

export function loadSignUpArtwork(): Promise<{ default: ComponentType<ArtworkProps> }> {
  loading ??= import('./MttArtwork').catch((error) => {
    loading = null; // the next card asks again
    throw error;
  });
  return loading.then(
    ({ MttArtwork }) => {
      ready = MttArtwork;
      return { default: MttArtwork };
    },
    (error) => {
      reportError(error, 'SignUpHost.artwork');
      return { default: () => null };
    }
  );
}

/** The loaded component, drawn in the card's first frame, or null. */
export function readySignUpArtwork(): ComponentType<ArtworkProps> | null {
  return ready;
}

/** Fetch the module and this event's picture. Never throws, never blocks. */
export function preloadSignUpArtwork(tournament: unknown): void {
  if (!tournament) return;
  void loadSignUpArtwork()
    .then(() => loading)
    .then((module) => {
      const src = module?.mttArtworkPicture(tournament);
      if (!src || pictures.has(src) || typeof Image === 'undefined') return;
      pictures.add(src);
      const picture = new Image();
      picture.referrerPolicy = 'no-referrer';
      picture.onerror = () => pictures.delete(src);
      picture.src = src;
    })
    .catch(() => {
      /* the card still opens, with the artwork arriving when it can */
    });
}
