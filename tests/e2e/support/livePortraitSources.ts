import type { Page } from '@playwright/test';

export type PortraitSource = (image: HTMLImageElement) => HTMLImageElement;

/**
 * A normal <img> may show a public cross-origin portrait while tainting any
 * canvas it touches. Read the selected resource anonymously, as the Cobalt
 * matrix does, without changing the seat or its request credentials. Keep
 * the handles in the browser and the geometry read synchronous in one frame.
 */
export function livePortraitSources(page: Page) {
  return page.evaluateHandle(async () => {
    const readable = new WeakMap<HTMLImageElement, HTMLImageElement>();
    const images = document.querySelectorAll<HTMLImageElement>('.table-page .seat__avatar-img');
    await Promise.all(
      Array.from(images, async (image) => {
        const src = image.currentSrc || image.src;
        if (
          !image.naturalWidth ||
          !image.getBoundingClientRect().width ||
          image.crossOrigin !== null ||
          !/^https?:/.test(src) ||
          new URL(src).origin === location.origin
        )
          return;
        const probe = new Image();
        probe.crossOrigin = 'anonymous';
        await new Promise<void>((resolve) => {
          const finish = () => {
            clearTimeout(timer);
            probe.onload = probe.onerror = null;
            resolve();
          };
          const timer = setTimeout(finish, 5000);
          probe.onerror = finish;
          probe.onload = () => {
            readable.set(image, probe);
            finish();
          };
          probe.src = src;
        });
      })
    );
    return (image: HTMLImageElement) => {
      const probe = readable.get(image);
      // Never apply a former occupant's silhouette after a seat or srcset
      // change. On refusal the original draw still fails closed.
      return probe &&
        (image.currentSrc || image.src) === probe.src &&
        probe.naturalWidth === image.naturalWidth &&
        probe.naturalHeight === image.naturalHeight
        ? probe
        : image;
    };
  });
}
