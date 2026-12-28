import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  COBALT_ART_HEIGHT,
  COBALT_ART_WIDTH,
  COBALT_ELEMENTS,
  COBALT_FRAMES,
} from '../src/components/tournament/TournamentCobaltFrame';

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
    expect(SCREEN).toMatch(/Next: Level[\s\S]*?currentLevel == null[\s\S]*?: currentLevel \+ 1/);
    expect(SCREEN).toContain('readCommittedTournamentBlinds(');
    expect(SCREEN).toContain('playersRemainingProp ?? currentFacts?.playersRemaining');
    expect(SCREEN).toContain('averageStackProp ?? currentFacts?.averageStack');
    expect(SCREEN).toContain('prizePoolProp ?? currentFacts?.prizePool');
    expect(SCREEN).toContain('{myPlayer && (');
    expect(SCREEN).toContain('topPlayers.slice(0, 5).map');
  });

  it('uses the approved Cobalt artwork for the silver action controls', () => {
    expect(SCREEN + CSS).not.toMatch(/pillInk="gold"|#ffd700|255, 215, 0/i);
    expect(SCREEN).toContain("import '../tournament/TournamentCobalt.css'");
    expect(CSS).toContain('var(--cobalt-accent');
    expect(SCREEN).toContain('<TournamentCobaltFrame variant="silver" />');
    expect(CSS).toMatch(
      /\.break-screen__waiting\s*\{[^}]*position:\s*relative;[^}]*isolation:\s*isolate;[^}]*min-height:\s*max\(48px, 12cqw\);[^}]*border:\s*0;[^}]*background:\s*transparent/s
    );
    expect(CSS).not.toMatch(/border-image:|tournament-break-v3\//);
  });

  it('keeps the approved Cobalt artwork on the full card and live hand notice', () => {
    // Dan rejected the CSS approximation on December 15, 2026. Both states
    // use the approved reference artwork while keeping live text and actions.
    const frame = readFileSync(
      resolve(ROOT, 'src/components/tournament/TournamentCobaltFrame.tsx'),
      'utf8'
    );
    expect(frame).toContain('assets/club-buttons/cobalt-dashboard/approved-reference.webp');
    const artwork = readFileSync(
      resolve(ROOT, 'public/assets/club-buttons/cobalt-dashboard/approved-reference.webp')
    );
    expect(createHash('sha256').update(artwork).digest('hex')).toBe(
      'cd01f2790cdf0a83e24fa92d9dae049291b2d47f84d73af4fba148f706d1f222'
    );
    // Parse exact WebP canvas dimensions from the shipped RIFF/VP8X header and
    // prove every Cobalt SVG slice sits strictly inside the board and clear of
    // the 7px outer paper border documented in docs/art/matte-baseline.json.
    expect(artwork.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(artwork.subarray(8, 16).toString('ascii')).toBe('WEBPVP8X');
    const webpWidth = 1 + (artwork[24] | (artwork[25] << 8) | (artwork[26] << 16));
    const webpHeight = 1 + (artwork[27] | (artwork[28] << 8) | (artwork[29] << 16));
    expect(webpWidth).toBe(COBALT_ART_WIDTH);
    expect(webpHeight).toBe(COBALT_ART_HEIGHT);
    const OUTER_PAPER_CLEARANCE_PX = 8;
    for (const [name, slice] of Object.entries(COBALT_FRAMES)) {
      expect(slice.x, `${name}.x`).toBeGreaterThanOrEqual(OUTER_PAPER_CLEARANCE_PX);
      expect(slice.y, `${name}.y`).toBeGreaterThanOrEqual(OUTER_PAPER_CLEARANCE_PX);
      expect(slice.x + slice.width, `${name}.right`).toBeLessThanOrEqual(
        COBALT_ART_WIDTH - OUTER_PAPER_CLEARANCE_PX
      );
      expect(slice.y + slice.height, `${name}.bottom`).toBeLessThanOrEqual(
        COBALT_ART_HEIGHT - OUTER_PAPER_CLEARANCE_PX
      );
      expect(slice.width - slice.side * 2, `${name} inner width`).toBeGreaterThan(0);
      expect(slice.height - slice.top - slice.bottom, `${name} inner height`).toBeGreaterThan(0);
    }
    expect(COBALT_FRAMES.break.x).toBe(802);
    for (const [name, slice] of Object.entries(COBALT_ELEMENTS)) {
      expect(slice.x, `${name}.x`).toBeGreaterThanOrEqual(OUTER_PAPER_CLEARANCE_PX);
      expect(slice.y, `${name}.y`).toBeGreaterThanOrEqual(OUTER_PAPER_CLEARANCE_PX);
      expect(slice.x + slice.width, `${name}.right`).toBeLessThanOrEqual(
        COBALT_ART_WIDTH - OUTER_PAPER_CLEARANCE_PX
      );
      expect(slice.y + slice.height, `${name}.bottom`).toBeLessThanOrEqual(
        COBALT_ART_HEIGHT - OUTER_PAPER_CLEARANCE_PX
      );
    }
    // Every Cobalt component directly imports TournamentCobalt.css so standalone
    // harnesses and code-split bundles never paint chrome without stacking rules.
    expect(frame).toContain("import './TournamentCobalt.css'");
    const cobaltCss = readFileSync(
      resolve(ROOT, 'src/components/tournament/TournamentCobalt.css'),
      'utf8'
    );
    const dockCss = readFileSync(
      resolve(ROOT, 'src/components/tournament/TournamentHUD.css'),
      'utf8'
    );
    expect(cobaltCss).toMatch(/\.tournament-cobalt__chrome\s*\{[^}]*z-index:\s*-1;/s);
    expect(dockCss).toMatch(/\.tournament-dock\s*\{[^}]*isolation:\s*isolate;/s);
    expect(CSS).toMatch(/\.break-screen__my-position\s*\{[^}]*isolation:\s*isolate;/s);
    expect(CSS).toMatch(
      /\.break-screen__addon-btn,\s*\.break-screen__view-table,\s*\.break-screen__waiting\s*\{[^}]*isolation:\s*isolate;/s
    );
    expect(CSS).toMatch(/\.break-screen__minimized\s*\{[^}]*isolation:\s*isolate;/s);
    expect(SCREEN).toContain('<TournamentCobaltFrame variant="status" />');
    expect(SCREEN).not.toContain('<SpadeConsole');
    expect(SCREEN).toContain('className="break-screen__content"');
    expect(SCREEN).toContain('className="break-screen__body"');
    expect(SCREEN).toContain('className="break-screen tournament-cobalt"');
    expect(SCREEN).toContain('break-screen__minimized tournament-cobalt');
    expect(SCREEN).toContain('<TournamentBreakBrand />');
    expect(SCREEN).toContain('<TournamentCobaltBrand />');
    expect(SCREEN).toContain('<TournamentCobaltCloseArt />');
    expect(SCREEN).toContain('<TournamentCobaltHeaderArt />');
    expect(SCREEN).toContain('<TournamentCobaltFrame variant="break" />');
    expect(SCREEN).toContain('aria-label="Close"');
    expect(SCREEN).toContain('onClick={() => setMinimized(true)}');
    expect(CSS).toMatch(
      /\.break-screen__frame\s*\{[^}]*position:\s*relative;[^}]*isolation:\s*isolate/s
    );
    expect(CSS).not.toContain('var(--cobalt-frame');
    expect(CSS).not.toContain('.break-screen__content::before');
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
      /\.break-screen__minimized--on-table\s*\{[^}]*position:\s*absolute;[^}]*top:\s*50%/s
    );
    expect(CSS).toContain('calc(var(--bottom-nav-clearance, 44px) + 12px)');
    expect(CSS).toMatch(/\.break-screen__minimized\s*\{[^}]*width:\s*min\(\d+px,\s*\d+%\)/s);
    expect(CSS).toContain("background: #031226 url('/assets/break-clock-v1.webp')");
    expect(CSS).toContain('.table-scaler:has(> .break-screen__clock-card) .table-brand');
    expect(CSS).toMatch(
      /\.break-screen__minimized--notice\.break-screen__minimized--on-table\s*\{[^}]*top:\s*65%/s
    );
    expect(SCREEN).toContain('createPortal(button, tableAnchor)');
    expect(PAGE).toContain('tableAnchorRef={tableScalerRef}');
    expect(MODALS).toContain('tableAnchorRef={tableAnchorRef}');
  });
});
