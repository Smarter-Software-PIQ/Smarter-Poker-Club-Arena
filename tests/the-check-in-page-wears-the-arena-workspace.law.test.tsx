import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../src/stores/useUserStore', () => ({
  useUserStore: (select: (state: unknown) => unknown) => select({ user: { id: 'member-1' } }),
}));

import { MemberRewardCard } from '../src/components/member-rewards/MemberRewardCard';
import type { Catalog, Pilot } from '../src/components/member-rewards/memberRewards';

const read = (file: string) => readFileSync(join(process.cwd(), file), 'utf8');
const catalog = JSON.parse(read('public/rewards/daily-v2/catalog.json')) as Catalog;
const state: Pilot = {
  program: 'daily_v1',
  lane: 'arena',
  date: '2026-12-24',
  resetAt: '2099-01-01T06:00:00Z',
  day: 5,
  chapter: 1,
  slot: 5,
  eligible: true,
  claimed: false,
  receipt: null,
  choices: ['arena-steel'],
  owned: [],
  history: [],
  recognition: [],
};
const show = (props: { arena?: boolean; modal?: boolean; wallet?: boolean }) =>
  render(
    <MemoryRouter>
      <MemberRewardCard
        state={state}
        catalog={catalog}
        busy={false}
        error=""
        act={async () => undefined}
        protect={async () => undefined}
        refresh={() => undefined}
        {...props}
      />
    </MemoryRouter>
  ).container;

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
});
afterEach(cleanup);

describe('the check-in is a page of the arena', () => {
  it('has the mast, chrome keys and an arena case, and still claims', () => {
    const page = show({ arena: true });
    expect(page.querySelector('.arena-workspace .arena-workspace-mast')).not.toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'Club Arena Check-In' })).toBeVisible();
    expect(page.querySelector('nav.arena-switch [aria-pressed="true"]')).not.toBeNull();
    expect(page.querySelector('.arena-case .mr-cta')).not.toBeNull();
    expect(page.querySelector('.mr-panel')).toBeNull();
  });

  it('switches VIP picture keys without losing the selected view or claiming a reward', () => {
    const page = show({ arena: true });
    expect(page.querySelector('.vip-rewards .vip-scene')?.getAttribute('data-scene')).toBe(
      'bonuses'
    );
    for (const label of ['Calendar', 'Receipts', 'Today']) {
      const tab = screen.getByRole('button', { name: label });
      expect(tab.querySelector('img')?.getAttribute('alt')).toBe('');
      fireEvent.click(tab);
      expect(tab.getAttribute('aria-pressed')).toBe('true');
      expect(page.querySelectorAll('.vip-tile[aria-pressed=true]')).toHaveLength(1);
    }
    expect(page.querySelector('.mr-cta')).not.toBeNull();
  });

  it.each([{ modal: true }, { wallet: true }])('leaves %o in its own dress', (props) => {
    const page = show(props);
    expect(page.querySelector('.mr-panel')).not.toBeNull();
    expect(page.querySelector('.arena-workspace')).toBeNull();
  });

  it('scopes every rule of the page sheet to the page', () => {
    const css = read('src/components/member-rewards/memberRewardsArena.css')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/@media[^{]*\{/g, '');
    for (const rule of css.match(/[^{}]+(?=\{)/g) ?? []) {
      expect(rule.trim()).toMatch(/^\.arena-workspace(\.mr-arena| \.arena-workspace\.mr-arena)/);
    }
    expect(css).not.toMatch(/:hover/);
  });
});
