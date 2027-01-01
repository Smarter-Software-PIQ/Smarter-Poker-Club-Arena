import { useState } from 'react';
import { avatarHeadTile } from '../../lib/avatarHeads';
import {
  getAvatarWithFallback,
  getDefaultPokerAvatarUrl,
  OFFLINE_POKER_AVATAR,
} from '../../utils/avatarGenerator';
import { seatPortrait } from '../table/seatPortrait';
import './AvatarHead.css';

/**
 * An avatar drawn the way the table draws it: head and shoulders, filling a
 * square box. Library art has its own head tile; a player's own portrait, or a
 * library avatar with no tile yet, is cropped here to the table's window.
 */
export function AvatarHead({
  url,
  seed,
  name,
  alt,
  eager = false,
}: {
  url: string;
  seed: string;
  name: string;
  alt: string;
  eager?: boolean;
}) {
  const sources = [
    avatarHeadTile(url),
    getAvatarWithFallback(url, seed, name, 256),
    getDefaultPokerAvatarUrl(),
    OFFLINE_POKER_AVATAR,
  ].filter((source): source is string => !!source);
  const [failed, setFailed] = useState({ url, count: 0 });
  const step = failed.url === url ? Math.min(failed.count, sources.length - 1) : 0;
  const src = sources[step];
  const crop = src === avatarHeadTile(url) ? undefined : seatPortrait(src);

  return (
    <span className="avatar-head">
      <img
        key={src}
        src={src}
        alt={alt}
        decoding="async"
        loading={eager ? 'eager' : 'lazy'}
        draggable={false}
        className={crop ? 'avatar-head__img avatar-head__img--crop' : 'avatar-head__img'}
        style={
          crop && {
            height: `${100 / crop.height}%`,
            top: `${(-100 * crop.start) / crop.height}%`,
          }
        }
        onError={() => setFailed({ url, count: step + 1 })}
      />
    </span>
  );
}
