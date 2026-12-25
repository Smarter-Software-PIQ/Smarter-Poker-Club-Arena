import { useState } from 'react';
import { resolveClubLogoUrl } from '../../utils/clubLogo';

/**
 * The club's logo, or its initial when there is none (or it no longer loads).
 * `priority` is for a logo above the fold, such as a page mast: it loads at
 * once instead of waiting for the lazy-load observer (Dan 2026-12-24).
 */
export default function ClubDashboardAvatar({
  src,
  name,
  priority = false,
}: {
  src?: string;
  name: string;
  priority?: boolean;
}) {
  const [failedSource, setFailedSource] = useState<string>();
  // A retired animal crest is no logo: the club shows its initial instead.
  const url = resolveClubLogoUrl(src);
  if (!url || failedSource === url) return <span>{name.charAt(0)}</span>;
  return (
    <img
      src={url}
      alt={name}
      loading={priority ? 'eager' : 'lazy'}
      decoding="async"
      {...(priority ? { fetchPriority: 'high' as const } : {})}
      onError={() => setFailedSource(url)}
    />
  );
}
