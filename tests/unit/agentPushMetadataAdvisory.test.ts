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

  it('asks for the section on every path the required check asks it for', () => {
    // On 2026-12-26 it told the author of two migrations that no gate applied; the check failed.
    for (const file of [
      'supabase/migrations/20261226012415_x.sql',
      'src/services/CashoutService.ts',
      'server/src/http/auth.ts',
      '.github/workflows/ci.yml',
    ]) {
      const res = analyzePrMetadata([file]);
      expect(res.sensitiveHits, file).toEqual([file]);
      expect(
        res.lines.some((l) => l.includes('--auto')),
        file
      ).toBe(false);
    }
  });

  it('says it could not tell when the register is missing', () => {
    const res = analyzePrMetadata(['src/components/LobbyBanner.tsx'], { rootDir: '/nonexistent' });
    expect(res.lines.join()).toContain('Could not read .github/CODEOWNERS');
    expect(res.lines.join()).not.toContain('--auto');
  });

  it('gives clean auto-merge hint for ordinary client-only changes', () => {
    const res = analyzePrMetadata(['src/components/LobbyBanner.tsx']);
    expect(res.requiredLanes).toEqual([]);
    expect(res.needsSecurityReview).toBe(false);
    expect(res.lines.some((l) => l.includes('--auto'))).toBe(true);
  });
});
