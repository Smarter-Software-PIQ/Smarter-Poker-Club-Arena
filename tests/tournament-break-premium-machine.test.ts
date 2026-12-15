import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const SCREEN = readFileSync(
  resolve(ROOT, 'src/components/table/TournamentBreakScreen.tsx'),
  'utf8'
);
const CSS = readFileSync(resolve(ROOT, 'src/components/table/TournamentBreakScreen.css'), 'utf8');

const PAGE = readFileSync(resolve(ROOT, 'src/pages/TablePage.tsx'), 'utf8');
const MODALS = readFileSync(resolve(ROOT, 'src/components/table/TableModalsLayer.tsx'), 'utf8');

describe('tournament break console', () => {
  it('keeps the live clock, next level, field, hero, and five leaders connected', () => {
    expect(SCREEN).toContain('breakEndsAtMs - serverNow()');
    expect(SCREEN).toMatch(
      /Coming Next: Level[\s\S]*?currentLevel == null[\s\S]*?: currentLevel \+ 1/
    );
    expect(SCREEN).toContain('readCommittedTournamentBlinds(');
    expect(SCREEN).toContain('playersRemainingProp ?? currentFacts?.playersRemaining');
    expect(SCREEN).toContain('averageStackProp ?? currentFacts?.averageStack');
    expect(SCREEN).toContain('prizePoolProp ?? currentFacts?.prizePool');
    expect(SCREEN).toContain('{myPlayer && (');
    expect(SCREEN).toContain('topPlayers.slice(0, 5).map');
  });

  it('uses the approved Cobalt inks and source-owned controls across the add-on states', () => {
    expect(SCREEN + CSS).not.toMatch(/pillInk="gold"|#ffd700|255, 215, 0/i);
    expect(SCREEN).toContain("import '../tournament/TournamentCobalt.css'");
    expect(CSS).toContain('var(--cobalt-accent');
    expect(CSS).toMatch(
      /\.break-screen__addon-btn\s*\{[^}]*min-height:\s*48px;[^}]*border:\s*1px solid var\(--cobalt-silver/s
    );
    expect(CSS).not.toMatch(/border-image:|tournament-break-v3\//);
  });

  it('shares the approved Cobalt frame between the full card and the on-table card', () => {
    // Dan selected Cobalt on December 14, 2026. The full and minimized
    // cards now share the dashboard tokens instead of the previous raster
    // master; closing the popup still preserves its live on-table state.
    expect(SCREEN).not.toContain('<SpadeConsole');
    expect(SCREEN).toContain('className="break-screen__content"');
    expect(SCREEN).toContain('className="break-screen__body"');
    expect(SCREEN).toContain('className="break-screen tournament-cobalt"');
    expect(SCREEN).toContain('break-screen__minimized tournament-cobalt');
    expect(SCREEN).toContain('<TournamentBreakBrand />');
    expect(SCREEN).toContain('aria-label="Close"');
    expect(SCREEN).toContain('onClick={() => setMinimized(true)}');
    expect(CSS).toMatch(
      /\.break-screen__content,\s*\.break-screen__minimized\s*\{[^}]*border:\s*1px solid transparent[^}]*background:\s*var\(--cobalt-surface[^}]*var\(--cobalt-frame/s
    );
    expect(CSS).not.toContain('clip-path');
    expect(CSS).not.toContain('club-utility-shell');
    expect(CSS).not.toContain('club-nav-shell');
  });

  it('keeps the complete frame fixed while only its glass scrolls on short screens', () => {
    expect(CSS).toMatch(/\.break-screen__body\s*\{[^}]*min-height:\s*0;[^}]*overflow-y:\s*auto/s);
    expect(CSS).toMatch(/\.break-screen__header\s*\{[^}]*flex-shrink:\s*0/s);
    expect(CSS).toMatch(
      /\.break-screen\s*\{[^}]*pointer-events:\s*none;[^}]*background:\s*transparent/s
    );
    expect(SCREEN).toContain('aria-modal="false"');
    expect(CSS).toContain('@media (max-height: 500px)');
    expect(CSS).toMatch(
      /\.break-screen__minimized--on-table\s*\{[^}]*position:\s*absolute;[^}]*top:\s*65%/s
    );
    expect(CSS).toContain('calc(var(--bottom-nav-clearance, 44px) + 12px)');
    expect(CSS).toMatch(/\.break-screen__minimized\s*\{[^}]*width:\s*min\(\d+px,\s*\d+%\)/s);
    expect(SCREEN).toContain('createPortal(button, tableAnchor)');
    expect(PAGE).toContain('tableAnchorRef={tableScalerRef}');
    expect(MODALS).toContain('tableAnchorRef={tableAnchorRef}');
  });
});
