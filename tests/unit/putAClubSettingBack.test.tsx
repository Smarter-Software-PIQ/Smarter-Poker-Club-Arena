/**
 * AN OWNER PUTS A SETTING BACK (2027-01-02): a wrong name, rake, switch or logo saved by mistake is
 * one tap from how it was, and nothing newer is undone with it.
 */
import { readFileSync } from 'node:fs';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ update: vi.fn(), eq: vi.fn(), answer: {} as object, emit: vi.fn() }));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: (table: string) => ({
      update: (row: object) => {
        h.update(table, row);
        return {
          eq: (...on: unknown[]) => {
            h.eq(...on);
            return { select: async () => h.answer };
          },
        };
      },
    }),
  },
}));
vi.mock('../../src/core/MasterBus', () => ({ masterBus: { emit: h.emit } }));

import ClubSettingsUndo from '../../src/components/club/ClubSettingsUndo';
import { afterPutBack, putSettingsBack, savesToPutBack } from '../../src/hooks/useClubSettingsUndo';

const row = (id: string, before_state: object, after_state: object) => ({
  id,
  created_at: '2027-01-02T07:00:00Z',
  before_state,
  after_state,
});
const NOW = {
  name: 'Acess',
  default_rake_percent: 50,
  rake_cap: -1,
  is_public: false,
  logo_url: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  h.answer = { data: [{ id: 'club' }], error: null };
});

describe('what can be put back', () => {
  it('is what the newest save of each setting replaced, while it still stands', () => {
    const saves = savesToPutBack(
      [
        row(
          '4',
          { default_rake_percent: 5, rake_cap: 2 },
          { default_rake_percent: 50, rake_cap: null }
        ),
        row('3', { name: 'Aces', settings: {} }, { name: 'Acess', settings: { a: 1 } }),
        // An older rake is behind a newer one, and this switch has since been moved elsewhere.
        row('2', { default_rake_percent: 4 }, { default_rake_percent: 5 }),
        row('1', { is_public: false }, { is_public: true }),
      ],
      NOW
    );
    expect(saves.map((s) => [s.id, s.before])).toEqual([
      ['4', { default_rake_percent: 5, rake_cap: 2 }],
      ['3', { name: 'Aces' }],
    ]);
    expect(saves[0].changes.map((c) => [c.label, c.was, c.now])).toEqual([
      ['Rake %', '5', '50'],
      ['Rake Cap', '2', 'House Schedule'],
    ]);
  });

  it('is nothing when there is no record', () => {
    expect(savesToPutBack(null, NOW)).toEqual([]);
  });
});

describe('putting it back', () => {
  const save = (before: object) => ({ id: '1', at: '2027-01-02T07:00:00Z', before, changes: [] });

  it('writes what was there and nothing else', async () => {
    await putSettingsBack('club', save({ default_rake_percent: null, name: 'Aces' }));
    expect(h.update).toHaveBeenCalledExactlyOnceWith('clubs', {
      default_rake_percent: null,
      name: 'Aces',
    });
    expect(h.eq).toHaveBeenCalledWith('id', 'club');
    expect(h.emit).toHaveBeenCalledWith('CLUB_SETTINGS_UPDATED', { clubId: 'club' });
  });

  it('puts a logo back everywhere it is shown, and never a picture that is gone', async () => {
    const head = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('fetch', head);
    await putSettingsBack('club', save({ logo_url: 'https://x/old.png' }));
    expect(h.update).toHaveBeenCalledWith('clubs', {
      logo_url: 'https://x/old.png',
      avatar_url: 'https://x/old.png',
    });
    h.update.mockClear();
    head.mockResolvedValue({ ok: false });
    await expect(putSettingsBack('club', save({ logo_url: 'https://x/old.png' }))).rejects.toThrow(
      'No Longer On File'
    );
    expect(h.update).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('is not called done when no row was written', async () => {
    h.answer = { data: [], error: null };
    await expect(putSettingsBack('club', save({ name: 'Aces' }))).rejects.toThrow(
      'Only The Club Owner'
    );
    expect(h.emit).not.toHaveBeenCalled();
  });

  it('keeps what the owner has typed and not saved, and never the mistake beside it', () => {
    const saved = { name: 'Acess', default_rake_percent: 50, rake_cap: 3, description: 'Old' };
    const typed = { ...saved, description: 'Half Typed', rake_cap: 4 };
    const undo = save({ name: 'Aces', default_rake_percent: null, rake_cap: 2, logo_url: null });
    expect(afterPutBack(typed, saved, undo)).toEqual({
      // The rake cap he was typing in is still his edit; the two mistakes are gone from the form.
      form: { name: 'Aces', default_rake_percent: -1, rake_cap: 4, description: 'Half Typed' },
      saved: { name: 'Aces', default_rake_percent: -1, rake_cap: 2, description: 'Old' },
    });
  });

  it('is one tap, with no question', () => {
    const putBack = vi.fn();
    const saves = savesToPutBack([row('1', { name: 'Aces' }, { name: 'Acess' })], NOW);
    render(<ClubSettingsUndo saves={saves} busy={false} onPutBack={putBack} />);
    expect(document.body.textContent).toContain('Name Was Aces, Now Acess');
    fireEvent.click(screen.getByRole('button', { name: 'Put Back Name' }));
    expect(putBack).toHaveBeenCalledExactlyOnceWith(saves[0]);
  });
});

it('the settings page keeps the logo it replaces, so there is one to put back', () => {
  const page = readFileSync('src/pages/ClubSettingsPage.tsx', 'utf8');
  const removed = [...page.matchAll(/\.remove\(\[(\w+)\]\)/g)].map((m) => m[1]);
  // Only an upload whose save failed is taken away again.
  expect(removed).toEqual(['uploadedPath']);
  expect(page).toContain('<ClubSettingsUndo saves={savesToUndo}');
});
