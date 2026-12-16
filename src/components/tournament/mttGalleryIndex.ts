// Shipped only on demand when opening the editor. In dev Vite returns
// ordinary image URLs and the editor uses the original static catalogue.
export const thumbnails = import.meta.glob<{ webp: string | null; avif: string | null } | string>(
  './mtt-art/*.webp',
  { eager: true, import: 'default', query: '?mtt-gallery' }
);
