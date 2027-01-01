import { useState, type ImgHTMLAttributes, type ReactNode } from 'react';

/**
 * A club's own picture, or the club's default mark when there is none or its
 * file no longer loads. Never the browser's broken image (2027-01-01: a saved
 * address can outlive its file). Pass `src` through resolveClubLogoUrl first.
 */
export default function ClubLogoImage({
  src,
  fallback = null,
  ...image
}: Omit<ImgHTMLAttributes<HTMLImageElement>, 'src' | 'onError'> & {
  src: string | null | undefined;
  fallback?: ReactNode;
}) {
  const [missing, setMissing] = useState<string>();
  if (!src || missing === src) return <>{fallback}</>;
  return <img alt="" {...image} src={src} onError={() => setMissing(src)} />;
}
