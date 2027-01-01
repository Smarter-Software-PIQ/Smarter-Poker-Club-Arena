import { cutNumberFormat } from '../../utils/format';
import { useEffect, useMemo, useState, type RefObject } from 'react';
import type { BrandingItem, BrandingScope } from '../../services/mttBranding';
import { mttTitle } from '../../utils/mttTitle';
import { totalBuyIn } from '../../utils/buyIn';
import { cardAssets, key, studioIssues, studioEvent } from './mttStudioInspection';

export type ImageCheck =
  | {
      width: number;
      height: number;
      pixels?: { soft: boolean; bright: boolean };
    }
  | 'failed'
  | 'timeout';

// Sample once per decoded file. Relative contrast and sharpness here describe
// the source below the lettering, not a certification of the composed graphic.
function sample(image: HTMLImageElement) {
  const canvas = document.createElement('canvas');
  canvas.width = 96;
  canvas.height = 48;
  const context = canvas.getContext('2d');
  if (!context) return;
  context.drawImage(image, 0, 0, 96, 48);
  const rgba = context.getImageData(0, 0, 96, 48).data;
  let edges = 0,
    bright = 0;
  for (let y = 0; y < 48; y++) {
    let prior = 0;
    for (let x = 0; x < 96; x++) {
      const i = (y * 96 + x) * 4;
      const luma =
        ((0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2]) * rgba[i + 3]) / 255;
      if (x > 0 && Math.abs(luma - prior) > 18) edges++;
      if (y >= 24 && luma > 190) bright++;
      prior = luma;
    }
  }
  return { soft: edges < 48, bright: bright > 96 * 24 * 0.35 };
}
export function inspectImage(url: string, signal: AbortSignal): Promise<ImageCheck> {
  return new Promise((resolve) => {
    const image = new Image();
    const finish = (result: ImageCheck) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      image.onload = null;
      image.onerror = null;
      resolve(result);
    };
    const abort = () => {
      finish('timeout');
      image.removeAttribute('src');
    };
    const timer = setTimeout(abort, 12000);
    if (signal.aborted) return abort();
    signal.addEventListener('abort', abort, { once: true });
    // Cross-origin servers can permit display and still refuse canvas reads.
    // In that case verify display separately and report the pixel check as unavailable.
    if (/^https?:/.test(url) && new URL(url).origin !== location.origin)
      image.crossOrigin = 'anonymous';
    image.onerror = () => {
      if (image.crossOrigin === 'anonymous') {
        image.removeAttribute('crossorigin');
        image.src = url;
      } else finish('failed');
    };
    image.onload = () => {
      const width = image.naturalWidth,
        height = image.naturalHeight;
      if (!width || !height) return finish('failed');
      try {
        finish({ width, height, pixels: sample(image) });
      } catch {
        finish({ width, height });
      } // A cross-origin image can render but disallow pixel reads.
    };
    image.referrerPolicy = 'no-referrer';
    image.src = url;
  });
}

export function imageIssues(role: string, check: ImageCheck) {
  if (check === 'failed') return [role + ' Failed To Load'];
  if (check === 'timeout') return [role + ' Load Unverified'];
  const { width, height, pixels } = check;
  const issues: string[] = [];
  const scene = role === 'Artwork';
  if (width < (scene ? 320 : 96) || height < (scene ? 154 : 96))
    issues.push(role + ' Low Resolution (' + width + ' × ' + height + ')');
  if (scene) {
    // The card has a 48cqi minimum height. Object-fit: cover discards the
    // excess along either axis. Flag a loss above one third on a phone.
    const ratio = (width / height) * 0.48;
    if (Math.min(ratio, 1 / ratio) < 2 / 3) issues.push('Review Mobile Crop');
    if (!pixels) issues.push('Contrast And Sharpness Unverified');
    else {
      if (pixels.soft) issues.push('Low Detail · Check Sharpness');
      if (pixels.bright) issues.push('Bright Background · Check Contrast');
    }
  }
  return issues;
}

const money = cutNumberFormat('en-US', { maximumFractionDigits: 2 });
export function previewIssues(scene: HTMLElement, event?: ReturnType<typeof studioEvent>) {
  const bounds = scene.getBoundingClientRect();
  const fields = Array.from(
    scene.querySelectorAll<HTMLElement>(
      '.mtt-scene-title,.mtt-scene-gtd,.mtt-scene-meta,.mtt-badge,.mtt-medallion'
    )
  );
  const boxes = fields.map((el) => el.getBoundingClientRect());
  const warnings: string[] = [];
  const title = scene.querySelector('.mtt-scene-title')?.textContent;
  if (!title) warnings.push('Missing Title Preview');
  else if (event && title !== mttTitle(event)) warnings.push('Outdated Preview Title');
  if (event) {
    const g = Number(event.guaranteed_prize);
    const expectedGtd = g > 0 && Number.isFinite(g) ? money.format(g) + ' Guaranteed' : '';
    if ((scene.querySelector('.mtt-scene-gtd')?.textContent ?? '') !== expectedGtd)
      warnings.push('Preview Guarantee Differs');
    if (event.buy_in_amount != null) {
      const total = totalBuyIn(event.buy_in_amount, event.buy_in_fee, event);
      const expected = total === 0 ? 'Free Entry' : money.format(total) + ' Entry';
      const shown = scene.querySelector('.mtt-scene-meta')?.textContent?.split(' · ').pop();
      if (expected !== shown) warnings.push('Preview Buy-In Differs');
    }
  }
  if (
    fields.some((el, i) => {
      const box = boxes[i];
      return (
        el.scrollWidth > el.clientWidth + 1 ||
        el.scrollHeight > el.clientHeight + 1 ||
        box.left < bounds.left - 1 ||
        box.right > bounds.right + 1 ||
        box.top < bounds.top - 1 ||
        box.bottom > bounds.bottom + 1
      );
    })
  )
    warnings.push('Preview Overflows Frame');
  if (
    boxes.some((a, i) =>
      boxes
        .slice(i + 1)
        .some(
          (b) =>
            Math.min(a.right, b.right) > Math.max(a.left, b.left) + 1 &&
            Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top) + 1
        )
    )
  )
    warnings.push('Preview Elements Overlap');
  return warnings;
}

type Report = Map<string, string[]>;
export function useStudioInspection(
  rows: BrandingItem[],
  scope: BrandingScope | null,
  board: RefObject<HTMLDivElement | null>,
  day: string
) {
  const staticReview = useMemo(
    () => studioIssues(rows, scope?.clubId, scope?.unionId),
    [rows, scope]
  );
  const assets = useMemo(
    () => rows.map((row) => ({ id: key(row), assets: cardAssets(row, scope?.clubId ?? '') })),
    [rows, scope]
  );
  const urls = useMemo(
    () =>
      JSON.stringify([
        ...new Set(assets.flatMap((row) => row.assets.map((a) => a.src).filter(Boolean))),
      ]),
    [assets]
  );
  const [images, setImages] = useState<{
    urls: string;
    scope: BrandingScope;
    read: Map<string, ImageCheck>;
  }>();
  const [layout, setLayout] = useState<{ rows: BrandingItem[]; day: string; read: Report }>();
  useEffect(() => {
    if (!scope) return;
    const queue: string[] = JSON.parse(urls);
    const read = new Map<string, ImageCheck>();
    const controller = new AbortController();
    async function worker() {
      while (queue.length && !controller.signal.aborted) {
        const src = queue.shift()!;
        read.set(src, await inspectImage(src, controller.signal));
      }
    }
    void Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker)).then(() => {
      if (!controller.signal.aborted) setImages({ urls, scope, read });
    });
    return () => controller.abort();
  }, [urls, scope]);
  useEffect(() => {
    const root = board.current;
    if (!root) return;
    let active = true;
    const byId = new Map(
      rows.map((row) => [key(row), studioEvent(row, scope?.clubId ?? '', row.art, scope?.unionId)])
    );
    function measure() {
      if (!root || !active) return;
      const read: Report = new Map();
      for (const article of root.querySelectorAll<HTMLElement>('article[data-preview]')) {
        const scene = article.querySelector<HTMLElement>('.mtt-scene');
        if (scene?.clientWidth)
          read.set(
            article.dataset.preview!,
            previewIssues(scene, byId.get(article.dataset.preview!))
          );
      }
      setLayout({ rows, day, read });
    }
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(root);
    measure();
    void document.fonts?.ready.then(measure);
    return () => {
      active = false;
      observer?.disconnect();
    };
  }, [board, rows, day, scope]);
  const checked = images?.urls === urls && images.scope === scope ? images.read : null;
  const layoutRead = layout?.rows === rows && layout.day === day ? layout.read : null;
  const issues = new Map(staticReview);
  for (const row of assets) {
    const extra = [...(layoutRead?.get(row.id) ?? [])];
    for (const { role, src } of row.assets) {
      const result = src && checked?.get(src);
      if (result) extra.push(...imageIssues(role, result));
    }
    if (extra.length) issues.set(row.id, [...(issues.get(row.id) ?? []), ...extra]);
  }
  return { issues, checked: checked?.size, measured: layoutRead?.size ?? 0 };
}
