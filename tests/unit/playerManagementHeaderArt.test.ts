import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const pages = [
  'ClubMembersPage',
  'MemberManagementPage',
  'PlayerStatisticsPage',
  'ClubApplicantsPage',
  'club/ClubRosterExportPage',
  'club/ClubChangeHistoryPage',
];

const source = (path: string) => readFileSync(join(__dirname, '..', '..', path), 'utf8');

describe('Player Management header artwork', () => {
  it.each(pages)('%s uses the shared spade layout', (page) => {
    const mast = source(`src/pages/${page}.tsx`).match(/<ArenaWorkspaceHeader\b[\s\S]*?\/>/)?.[0];
    expect(mast).toContain('layout="player-management"');
  });

  it('paints the approved spade from the shared workspace stylesheet', () => {
    const css = source('src/components/lobby/ArenaWorkspace.css');
    expect(css).toMatch(
      /\.arena-workspace \.arena-mast-split::before\s*\{[^}]*membership-obsidian-spade\.webp/
    );
  });
});
