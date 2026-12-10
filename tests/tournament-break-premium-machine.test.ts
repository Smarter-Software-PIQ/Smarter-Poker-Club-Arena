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

  it('uses cold console inks and the approved action plate across the add-on states', () => {
    expect(SCREEN + CSS).not.toMatch(/pillInk="gold"|#ffd700|255, 215, 0/i);
    expect(CSS).toContain('tournament-break-v3/add-on-action.webp');
  });

  it('shares the approved break frame between the full card and the on-table card', () => {
    // Dan approved this dedicated break master in December 2026 and asked
    // that closing the popup keep the same look on the table. Its live DOM
    // controls must not inherit a different shared-console skin.
    expect(SCREEN).not.toContain('<SpadeConsole');
    expect(SCREEN).toContain('className="break-screen__content"');
    expect(SCREEN).toContain('className="break-screen__body"');
    expect(SCREEN).toContain('aria-label="Close"');
    expect(SCREEN).toContain('onClick={() => setMinimized(true)}');
    expect(CSS).toMatch(
      /\.break-screen__content::before,\s*\.break-screen__minimized::before\s*\{[^}]*tournament-break-v3\/chassis\.webp/s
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
