import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ClubLobbyDesigner from '../../src/components/club/ClubLobbyDesigner';
import { normalizeLobbyDesign } from '../../src/lib/clubLobbyDesign';

const service = vi.hoisted(() => ({ readClubLobbyDesign: vi.fn(), saveClubLobbyDesign: vi.fn() }));
vi.mock('../../src/services/clubLobbyDesign', () => service);
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
const initial = normalizeLobbyDesign(null);
const launch = () =>
  render(
    <ClubLobbyDesigner clubId="club-a" ownerId="owner" clubName="Kings Club" clubNumber={25450} />
  );
const button = (name: string) => screen.getByRole('button', { name });
const tap = (name: string) => fireEvent.click(button(name));
const selectGame = (value: string) =>
  fireEvent.change(screen.getByLabelText('Cash Game'), { target: { value } });

afterEach(cleanup);
beforeEach(() => {
  vi.resetAllMocks();
  service.readClubLobbyDesign.mockResolvedValue(initial);
  service.saveClubLobbyDesign.mockImplementation(async (_club, _owner, _expected, next) => next);
});
it('lets an empty club preview both areas, save scoped choices, inherit a new default, and reset without publishing on tap', async () => {
  const { container } = launch();
  await screen.findByRole('button', { name: 'Signature' });
  expect(service.readClubLobbyDesign).toHaveBeenCalledWith('club-a');
  expect(button('Save Design')).toBeDisabled();
  tap('Skyline');
  tap('Centered');
  expect(container.querySelector('[data-header-art="membership-skyline"]')).toHaveAttribute(
    'data-header-layout',
    'centered'
  );
  tap('Cash Games');
  tap('Fountains');
  selectGame('nlh');
  expect(button('Fountains')).toHaveAttribute('aria-pressed', 'true');
  tap('Compact');
  tap('Mountain Sunrise');
  expect(container.querySelector('[data-board-scene="library-003"]')).toHaveAttribute(
    'data-cash-layout',
    'compact'
  );
  selectGame('plo4');
  expect(container.querySelector('[data-board-scene="vegas-fountains"]')).toHaveAttribute(
    'data-cash-layout',
    'panorama'
  );
  expect(service.saveClubLobbyDesign).not.toHaveBeenCalled();
  tap('Save Design');
  tap('Save Design');
  await screen.findByText('Lobby Design Saved');
  const expected = {
    header: { layout: 'centered', art: 'membership-skyline' },
    cash: { art: 'vegas-fountains' },
    games: { nlh: { layout: 'compact', art: 'library-003' } },
  };
  expect(service.saveClubLobbyDesign).toHaveBeenCalledTimes(1);
  expect(service.saveClubLobbyDesign).toHaveBeenCalledWith('club-a', 'owner', initial, expected);
  selectGame('nlh');
  tap('Use Cash Defaults For This Game');
  expect(button('Fountains')).toHaveAttribute('aria-pressed', 'true');
  tap('Discard Edits');
  expect(button('Mountain Sunrise')).toHaveAttribute('aria-pressed', 'true');
  tap('Reset All');
  expect(button('Match Game')).toHaveAttribute('aria-pressed', 'true');
  expect(service.saveClubLobbyDesign).toHaveBeenCalledTimes(1);
  tap('Save Design');
  await screen.findByText('Lobby Design Saved');
  expect(service.saveClubLobbyDesign).toHaveBeenLastCalledWith(
    'club-a',
    'owner',
    expected,
    initial
  );
});

it('recovers a failed read and retains unconfirmed edits until an explicit reload', async () => {
  service.readClubLobbyDesign.mockRejectedValueOnce(Error('offline'));
  launch();
  await screen.findByRole('alert');
  tap('Reload Design');
  await screen.findByRole('button', { name: 'Skyline' });
  tap('Skyline');
  service.saveClubLobbyDesign.mockRejectedValueOnce(Error('conflict'));
  tap('Save Design');
  await screen.findByRole('alert');
  expect(button('Skyline')).toHaveAttribute('aria-pressed', 'true');
  expect(button('Save Design')).toBeDisabled();
  expect(screen.queryByText('Lobby Design Saved')).toBeNull();
  service.readClubLobbyDesign.mockResolvedValue({
    ...initial,
    header: { art: 'membership-skyline' },
  });
  tap('Discard Edits And Reload');
  await waitFor(() => expect(button('Skyline')).toHaveAttribute('aria-pressed', 'true'));
  expect(button('Save Design')).toBeDisabled();
});

/* UPDATED 2026-12-24: the animal plaques (Jade Dragon, Silver Wolf, Golden
   Eagle and the Royal lion) were removed (Dan: no animals on any page). */
it('previews the seven extra header images and restores the selected image after reopening', async () => {
  const view = launch();
  await screen.findByRole('button', { name: 'Crown' });
  expect(button('Crown')).toHaveAttribute('aria-pressed', 'true');
  const images = [
    'Obsidian Spade',
    'Neon Palms',
    'Velvet Rose',
    'Midnight Yacht',
    'Violet Diamond',
    'Samurai',
    'Pearl Coast',
  ];
  const backgrounds = new Set<string>();
  for (const name of images) {
    tap(name);
    const preview = view.container.querySelector<HTMLElement>('[data-header-art]')!;
    expect(preview.dataset.headerArt).toBe('membership-' + name.toLowerCase().replace(' ', '-'));
    expect(button(name)).toHaveAttribute('aria-pressed', 'true');
    expect(preview.style.backgroundImage).toBeTruthy();
    backgrounds.add(preview.style.backgroundImage);
  }
  expect(backgrounds.size).toBe(images.length);
  expect(service.saveClubLobbyDesign).not.toHaveBeenCalled();
  tap('Save Design');
  await screen.findByText('Lobby Design Saved');
  const stored = normalizeLobbyDesign(service.saveClubLobbyDesign.mock.calls[0][3], true);
  view.unmount();
  service.readClubLobbyDesign.mockResolvedValue(stored);
  launch();
  expect(await screen.findByRole('button', { name: 'Pearl Coast' })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
});
