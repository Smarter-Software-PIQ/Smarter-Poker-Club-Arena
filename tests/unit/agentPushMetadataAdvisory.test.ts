import { describe, expect, it } from 'vitest';
import { analyzePrMetadata } from '../../scripts/ci/pr-metadata-advisory.mjs';

describe('pr-metadata-advisory', () => {
  it('flags locked release-custody files with exact Lane: advisory', () => {
    const res = analyzePrMetadata(['server/scripts/engine-release-installed-migrations.py']);
    expect(res.requiredLanes).toContain('release-custody');
    expect(res.lines.some((l) => l.includes('Lane: release-custody'))).toBe(true);
  });

  it('flags .github/ paths with exact ## Security review: advisory', () => {
    const res = analyzePrMetadata(['.github/scripts/dispatch-merged-migrations.sh']);
    expect(res.needsSecurityReview).toBe(true);
    expect(res.lines.some((l) => l.includes('## Security review:'))).toBe(true);
  });

  it('gives clean auto-merge hint for ordinary client-only changes', () => {
    const res = analyzePrMetadata(['src/components/LobbyBanner.tsx']);
    expect(res.requiredLanes).toEqual([]);
    expect(res.needsSecurityReview).toBe(false);
    expect(res.lines.some((l) => l.includes('--auto'))).toBe(true);
  });
});
