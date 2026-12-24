import { useState } from 'react';
import { resolveClubLogoUrl } from '../../utils/clubLogo';

export default function ClubDashboardAvatar({ src, name }: { src?: string; name: string }) {
  const [failedSource, setFailedSource] = useState<string>();
  // A retired animal crest is no logo: the club shows its initial instead.
  const url = resolveClubLogoUrl(src);
  if (!url || failedSource === url) return <span>{name.charAt(0)}</span>;
  return <img src={url} alt={name} loading="lazy" onError={() => setFailedSource(url)} />;
}
