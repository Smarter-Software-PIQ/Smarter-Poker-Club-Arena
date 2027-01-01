/** Send Diamonds finds a friend by typing, from the second letter (Dan, 2027-01-01). */
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { FriendSearchField } from '@/components/wallet/FriendSearchField';
import { searchFriends } from '@/utils/friendSearch';

const FRIENDS = [
  { id: 'a', name: 'Big River (#77)' },
  { id: 'b', name: 'Driver (#1042)' },
  { id: 'c', name: 'Jose Ace (#12)' },
  { id: 'd', name: 'River (#9)' },
  { id: 'e', name: 'River Rat (#1043)' },
  { id: 'f', name: 'WooWoo' },
  ...Array.from({ length: 1100 }, (_, i) => ({ id: `z${i}`, name: `Zed${i} (#${5000 + i})` })),
];
const ids = (text: string) => searchFriends(FRIENDS, text).map((f) => f.id);

function Host() {
  const [value, setValue] = useState('');
  return (
    <>
      <FriendSearchField
        label="Recipient"
        friends={FRIENDS}
        value={value}
        onChange={setValue}
        onSearch={() => {}}
        placeholder="Type"
      />
      <span data-testid="sent">{value}</span>
    </>
  );
}
const field = () => screen.getByLabelText('Recipient', { selector: 'input' }) as HTMLInputElement;
const type = (value: string) => {
  fireEvent.focus(field());
  fireEvent.change(field(), { target: { value } });
};
const sent = () => screen.getByTestId('sent').textContent;

afterEach(cleanup);

describe('the friend search ranks the list', () => {
  it('waits for two letters', () => {
    expect(ids('r')).toEqual([]);
    expect(ids(' r#')).toEqual([]);
    expect(ids('ri').length).toBeGreaterThan(0);
  });
  it('puts the exact name first, then starts, then words, then inside', () => {
    expect(ids('river')).toEqual(['d', 'e', 'a', 'b']);
  });
  it('reads case, accents, spacing and player numbers', () => {
    expect(ids('JOSÉ')).toEqual(['c']);
    expect(ids('riverrat')).toEqual(['e']);
    expect(ids('rat riv')).toEqual(['e']);
    // The player with that number comes first, then a name that holds it.
    expect(ids('#1042')).toEqual(['b', 'z1042']);
  });
  it('forgives one slip only when nothing matches as typed, and never in a number', () => {
    expect(ids('wowoo')).toEqual(['f']);
    expect(ids('rievr')).toContain('d');
    expect(ids('9999')).toEqual([]);
  });
});

describe('the recipient field', () => {
  it('shows nothing at one letter and at most eight rows after', () => {
    render(<Host />);
    type('z');
    expect(screen.queryByRole('listbox')).toBeNull();
    type('ze');
    expect(screen.getAllByRole('option')).toHaveLength(8);
    expect(screen.getByText(/Showing 8 Of 1,100/)).toBeTruthy();
  });
  it('a tap picks the friend and the field shows who is paid', () => {
    render(<Host />);
    type('river r');
    fireEvent.click(screen.getByRole('option', { name: 'River Rat (#1043)' }));
    expect(sent()).toBe('e');
    expect(field().value).toBe('River Rat (#1043)');
    expect(screen.queryByRole('listbox')).toBeNull();
  });
  it('arrows and Enter pick too', () => {
    render(<Host />);
    type('river');
    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(sent()).toBe('e');
  });
  it('typed text is never a recipient, and editing drops the last pick', () => {
    render(<Host />);
    type('River');
    fireEvent.blur(field());
    expect(sent()).toBe('');
    type('river');
    fireEvent.click(screen.getAllByRole('option')[0]);
    expect(sent()).toBe('d');
    type('River (#9');
    expect(sent()).toBe('');
  });
  it('says so when nobody matches', () => {
    render(<Host />);
    type('qqqqq');
    expect(screen.getByRole('status').textContent).toContain('No Friend Matches');
  });
});
