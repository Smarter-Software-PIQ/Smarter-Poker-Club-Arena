/**
 * Club Arena Micro Tasks player UI uses the World Hub offer-intelligence APIs:
 * a shown card records one view, a credit toast offers thumbs, stars stay, and
 * Highest Pay is not re-sorted by qualityScore.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const feed = readFileSync(join(ROOT, 'src/lib/earnDiamondsFeed.ts'), 'utf8');
const card = readFileSync(join(ROOT, 'src/components/lobby/MicroTaskCard.tsx'), 'utf8');
const menu = readFileSync(join(ROOT, 'src/components/lobby/MicroTasksMenu.tsx'), 'utf8');
const css = readFileSync(join(ROOT, 'src/components/lobby/ClubPromotions.css'), 'utf8');

describe('LAW: Micro Tasks record views and thumbs through the World Hub APIs', () => {
  it('records a view once a card is on screen and never invents a second activity route', () => {
    expect(feed).toContain("event: 'view'");
    expect(feed).toContain('watchMicroTaskCardView');
    expect(feed).toContain('IntersectionObserver');
    expect(card).toContain('watchMicroTaskCardView');
    expect(feed).toContain("OFFERWALL_ACTIVITY_PATH = '/api/offerwall/activity'");
    expect(feed).not.toContain('/api/offerwall/view');
  });

  it('keeps start on the existing activity body and does not add a click recorder', () => {
    expect(feed).toContain("event: 'start'");
    expect(feed).not.toContain("event: 'click'");
  });

  it('shows thumbs after a credit and keeps the star rating', () => {
    expect(menu).toContain('Thumbs Up');
    expect(menu).toContain('Thumbs Down');
    expect(menu).toContain('submitMicroTaskThumb');
    expect(menu).toContain('submitMicroTaskRating');
    expect(menu).toContain('Rate Completed Task');
    expect(feed).toContain("OFFERWALL_RATE_PATH = '/api/offerwall/rate'");
    expect(feed).toContain('submitMicroTaskThumb');
    expect(feed).toContain('{ thumb }');
  });

  it('stores feed intelligence without re-sorting Highest Pay', () => {
    expect(feed).toContain('qualityScore');
    expect(feed).toContain('thumbsUp');
    expect(feed).toContain('thumbsDown');
    expect(feed).toContain("options.key === 'top' && !query ? byReward : byServer");
    expect(feed).not.toMatch(/qualityScore[\s\S]{0,80}sort/);
  });

  it('wears no yellow, purple, pink, gold, amber or violet on the new thumb keys', () => {
    const thumbs = css.slice(css.indexOf('.micro-task-post-credit-toast__thumbs'));
    expect(thumbs).toContain('#86daff');
    expect(thumbs).not.toMatch(
      /#(?:f59e0b|fbbf24|fde68a|fcd34d|ffd700|a855f7|c084fc|ec4899|f472b6|d946ef)|(?:yellow|purple|pink|gold|amber|violet)/i
    );
    expect(menu).not.toMatch(/[★☆⭐🌟👍👎]/u);
  });
});
