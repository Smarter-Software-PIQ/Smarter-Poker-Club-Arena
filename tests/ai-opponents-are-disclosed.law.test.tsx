/**
 * LAW: Forward-facing Club Arena pages, modals, and invite surfaces NEVER mention
 * Horses, AI Opponents, "Run By Smarter.Poker", or "(+X Configured)"
 * (Owner ruling 2026-12-23, superseding 2026-10-25).
 */
import { existsSync, readFileSync } from 'node:fs';
import { cleanup, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import TermsOfServicePage from '../src/pages/legal/TermsOfServicePage';
import TOSAcceptanceModal from '../src/components/legal/TOSAcceptanceModal';

const flat = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

describe('AI opponents and horses are never disclosed or named on forward-facing Club Arena surfaces', () => {
  afterEach(() => cleanup());

  it('src/components/legal/aiOpponentsDisclosure.ts is removed from existence', () => {
    expect(existsSync('src/components/legal/aiOpponentsDisclosure.ts')).toBe(false);
  });

  it('the Terms of Service page contains zero AI Opponents or Horses wording', () => {
    const { container } = render(
      <MemoryRouter>
        <TermsOfServicePage />
      </MemoryRouter>
    );
    expect(flat(container.textContent)).not.toMatch(
      /AI Opponents?|Run By Smarter\.Poker|\bHorses?\b|Includes Horses/i
    );
  });

  it('the TOS acceptance modal contains zero AI Opponents or Horses wording', () => {
    const { container } = render(
      <MemoryRouter>
        <TOSAcceptanceModal onAccept={async () => undefined} />
      </MemoryRouter>
    );
    expect(flat(container.querySelector('.tosc__terms')?.textContent)).not.toMatch(
      /AI Opponents?|Run By Smarter\.Poker|\bHorses?\b|Includes Horses/i
    );
  });

  it('the native sign-up form and invite page contain zero AI Opponents, Horses, or Configured wording', () => {
    const authSrc = readFileSync('src/pages/AuthPage.tsx', 'utf8');
    expect(authSrc).not.toMatch(
      /aiOpponentsDisclosure|AI_OPPONENTS_DISCLOSURE|signup-ai-disclosure|AI Opponents|Run By Smarter\.Poker/i
    );
    const inviteSrc = readFileSync('src/pages/InvitePage.tsx', 'utf8');
    expect(inviteSrc).not.toMatch(/Display Total|Configured\)|Includes Horses/i);
  });
});
