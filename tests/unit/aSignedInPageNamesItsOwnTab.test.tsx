import { render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({ signedIn: false }));
vi.mock('../../src/lib/authUtils', () => ({ hasLocalSession: () => session.signedIn }));
import RouteSeo from '../../src/components/seo/RouteSeo';

/**
 * 2027-01-01 to 01-02: the public pages (#14728) gave /challenges, /cashier and seventeen more a title
 * for search engines, and wrote it over the title the signed-in page had set for itself.
 */
const open = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <RouteSeo />
    </MemoryRouter>
  );
const faq = () => document.getElementById('route-jsonld')?.textContent?.includes('FAQPage');

beforeEach(() => {
  document.head.innerHTML = '';
  document.title = 'Daily Challenges | Smarter Poker';
});

it('a signed-in page keeps the title it set, before and after the public details load', async () => {
  session.signedIn = true;
  open('/challenges');
  expect(document.title).toBe('Daily Challenges | Smarter Poker');
  await waitFor(() => expect(faq()).toBe(true));
  expect(document.title).toBe('Daily Challenges | Smarter Poker');
});

it('a visitor who is not signed in gets the public title', async () => {
  session.signedIn = false;
  open('/challenges');
  await waitFor(() => expect(document.title).toBe('Poker Arena Daily Challenges | Smarter.Poker'));
});

it('the public features page is titled for everybody', async () => {
  session.signedIn = true;
  open('/features');
  await waitFor(() => expect(document.title).toMatch(/Poker Arena.+\| Smarter\.Poker$/));
});
