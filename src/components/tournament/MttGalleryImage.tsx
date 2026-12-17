import { useState } from 'react';

export type PreviewCatalog = typeof import('./mttGalleryIndex').thumbnails;
type Props = { catalog: PreviewCatalog | null; source: string; name: string };

export function MttGalleryImage({ catalog, source, name }: Props) {
  const [failed, setFailed] = useState<string[]>([]);
  const item = catalog?.['./mtt-art/' + name + '.webp'];
  const preview = typeof item === 'object' ? item : undefined;
  const fallback = preview?.webp && !failed.includes(preview.webp) ? preview.webp : source;
  const avif = preview?.avif && !failed.includes(preview.avif) ? preview.avif : null;
  if (!catalog) return null;
  if (failed.includes(source)) return <span>Preview Unavailable</span>;
  return (
    <picture>
      {avif && <source type="image/avif" srcSet={avif} />}
      <img
        src={fallback}
        alt=""
        decoding="async"
        loading="lazy"
        onError={(event) => {
          const img = event.currentTarget;
          const url = avif && img.currentSrc && img.currentSrc !== img.src ? avif : fallback;
          setFailed((prev) => (prev.includes(url) ? prev : [...prev, url]));
        }}
      />
    </picture>
  );
}
