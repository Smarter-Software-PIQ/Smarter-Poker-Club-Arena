import React, { useEffect } from 'react';
import { publicStorageUrl } from '../../lib/storageUrl';

const BUTTON_ICONS = [
  'icon-addscreen',
  'icon-chat',
  'icon-hamburger',
  'icon-prevhand',
  'icon-rabbit',
  'icon-stats',
  'icon-timebank',
] as const;

let buttonImagesPreloaded = false;

/** Test helper to reset module-level deduplication state between unit tests. */
export function __resetButtonImagePreloaderForTests(): void {
  buttonImagesPreloaded = false;
}

// Preloads all 14 button assets once per session so multi-table mounts never
// inject 4x duplicated <link rel="preload"> nodes into the DOM.
function ButtonImagePreloaderImpl() {
  useEffect(() => {
    if (buttonImagesPreloaded || typeof document === 'undefined' || !document.head) return;
    buttonImagesPreloaded = true;
    const frag = document.createDocumentFragment();
    for (const icon of BUTTON_ICONS) {
      for (const theme of ['black', 'blue'] as const) {
        const href = publicStorageUrl('assets', `buttons/${theme}/${icon}.webp`);
        const link = document.createElement('link');
        link.rel = 'preload';
        link.as = 'image';
        link.href = href;
        link.dataset.caButtonPreload = `${theme}/${icon}`;
        frag.appendChild(link);
      }
    }
    document.head.appendChild(frag);
  }, []);

  return null;
}

export const ButtonImagePreloader = React.memo(ButtonImagePreloaderImpl);
