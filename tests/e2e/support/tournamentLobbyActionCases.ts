import { expect, test } from '@playwright/test';
import { entryFreezeLabel } from '../../../src/utils/entryFreeze';
import { findTournamentLobbyAction, tournamentLobbyAction } from './tournamentLobbyAction';

function board(content: string) {
  return `<main data-arena-surface="lobby-board" data-lobby-view="cards">
    <nav aria-label="Quick Tournament Filters">
      <button aria-pressed="true">Upcoming</button>
      <button aria-pressed="false" onclick="this.setAttribute('aria-pressed','true')">Live Now</button>
    </nav>
    <details><summary>Filters</summary><button>Register</button></details>
    ${content}
  </main>`;
}

function row(label: string) {
  return `<details><summary class="lobby-row">Event</summary>
    <button>Details</button><button onclick="document.body.dataset.selected=this.textContent">${label}</button>
  </details>`;
}

export function registerTournamentLobbyActionCases() {
  test('tournament verification opens only the matching closed event and can return to it', async ({
    page,
  }) => {
    await page.setContent(board(row('Unregister') + row('Register (20)') + row('Watch')));
    // The old visible-only readiness check saw no eligible events.
    await expect(page.getByRole('button', { name: /^(Register|Watch)/ })).toHaveCount(0);
    const register = await tournamentLobbyAction(page, 'register');
    await register!.click();
    await expect(page.locator('body')).toHaveAttribute('data-selected', 'Register (20)');
    await expect(page.locator('details[open]')).toHaveCount(1);
    await expect(register!).toBeVisible();
    const again = await tournamentLobbyAction(page, 'register');
    await expect(again!).toBeVisible();

    const watch = await tournamentLobbyAction(page, 'watch');
    await expect(page.getByRole('button', { name: 'Live Now' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await watch!.click();
    await expect(page.locator('body')).toHaveAttribute('data-selected', 'Watch');
    await expect(page.locator('details[open]')).toHaveCount(2);
  });

  test('tournament verification keeps its filter when the account answers late with another', async ({
    page,
  }) => {
    // The real lobby: a saved choice read late replaces the default, unless the
    // player has chosen since (usePlayerPreference).
    await page.setContent(`<main data-arena-surface="lobby-board" data-lobby-view="cards">
      <nav aria-label="Quick Tournament Filters">
        <button aria-pressed="true">Upcoming</button><button aria-pressed="false">Live Now</button>
      </nav>
      <details><summary class="lobby-row">Event</summary><button>Register (20)</button></details>
    </main>
    <script>
      const [upcoming, live] = document.querySelectorAll('nav button');
      let chosen = false;
      const show = (on, off) => {
        on.setAttribute('aria-pressed', 'true');
        off.setAttribute('aria-pressed', 'false');
      };
      upcoming.onclick = () => { chosen = true; show(upcoming, live); };
      live.onclick = () => { chosen = true; show(live, upcoming); };
      window.accountAnswers = () => { if (!chosen) show(live, upcoming); };
    </script>`);
    expect(await tournamentLobbyAction(page, 'register')).not.toBeNull();
    await page.evaluate(() => (window as unknown as { accountAnswers(): void }).accountAnswers());
    await expect(page.getByRole('button', { name: 'Upcoming' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
  });

  test('tournament verification waits out an engine break, and a hold that never ends still fails', async ({
    page,
  }) => {
    // The app's own words, so a new label cannot pass here and fail on production.
    const counting = entryFreezeLabel({ frozen: true, endsAtMs: 2_000 }, 0)!;
    const unknownEnd = entryFreezeLabel({ frozen: true, endsAtMs: null }, 0)!;
    await page.setContent(board(row(counting) + row('Watch')));
    await page.evaluate(() =>
      setTimeout(() => {
        const button = [...document.querySelectorAll('button')].find((b) =>
          b.textContent!.startsWith('Opens In')
        );
        button!.textContent = 'Register (20)';
      }, 1_500)
    );
    await expect((await tournamentLobbyAction(page, 'register'))!).toHaveText('Register (20)');

    await page.setContent(board(row(unknownEnd)));
    await expect(findTournamentLobbyAction(page, 'register', 1_000)).rejects.toThrow(
      'entry was still held'
    );
  });

  test('tournament verification distinguishes settled absence from a failed list', async ({
    page,
  }) => {
    await page.setContent(board('<p>No Tournaments Found</p>'));
    expect(await findTournamentLobbyAction(page, 'watch')).toEqual({
      button: null,
      reason: 'empty',
    });
    // Every live event is still in late registration: nothing to watch, nothing broken.
    await page.setContent(board(row('Late Register (5)') + row('Late Register (Free Buy)')));
    expect(await findTournamentLobbyAction(page, 'watch')).toEqual({
      button: null,
      reason: 'alternate-actions',
    });
    await page.setContent(board(row('Tournament Full') + row('Take A Seat (50)') + row('Watch')));
    expect(await tournamentLobbyAction(page, 'register')).toBeNull();
    await expect(page.locator('details[open]')).toHaveCount(0);
    await page.setContent(board(row('Entry Status Unavailable')));
    await expect(tournamentLobbyAction(page, 'register')).rejects.toThrow('Tournament row missing');
    await expect(tournamentLobbyAction(page, 'watch')).rejects.toThrow('Tournament row missing');
    await page.setContent(board(row('Unknown Control')));
    await expect(tournamentLobbyAction(page, 'watch')).rejects.toThrow('Tournament row missing');
    await page.setContent(board('<p>The Tournament List Could Not Be Loaded</p>'));
    await expect(tournamentLobbyAction(page, 'register')).rejects.toThrow(
      'Tournament list failed to load'
    );
  });
}
