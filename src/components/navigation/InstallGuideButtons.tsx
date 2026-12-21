import { APP_BASE_URL } from '../../lib/appBase';
import type { InstallPlatform } from '../../lib/pokerTutorial';
import styles from './InstallGuideButtons.module.css';

interface Props {
  drawer?: boolean;
  busy?: boolean;
  onSelect: (platform: InstallPlatform) => void;
}

export default function InstallGuideButtons({ drawer, busy, onSelect }: Props) {
  return (
    <div
      role="group"
      aria-label="Install The Web App"
      aria-busy={busy}
      className={styles.panel}
      data-placement={drawer ? 'drawer' : 'promotions'}
    >
      <div className={styles.title}>
        <img src={APP_BASE_URL + 'smarter-crest-192.png'} alt="" width="43" height="43" />
        <div>
          Install The Web App
          <small>Watch With Geeves</small>
        </div>
      </div>
      <div className={styles.choices}>
        {(['iphone', 'android'] as const).map((platform) => (
          <button key={platform} type="button" disabled={busy} onClick={() => onSelect(platform)}>
            <svg viewBox="0 0 24 24" width="23" height="23" aria-hidden="true">
              <circle cx="12" cy="12" r="11" stroke="#8cdaff" strokeWidth="1.5" fill="#03143277" />
              <path d="M10 6.8L18 12L10 17.2Z" fill="#effcff" />
            </svg>
            {platform === 'iphone' ? 'iPhone' : 'Android'}
          </button>
        ))}
      </div>
    </div>
  );
}
