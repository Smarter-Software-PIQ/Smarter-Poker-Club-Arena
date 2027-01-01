import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useDownlineMessage } from '../../src/hooks/useDownlineMessage';
import { LobbyClubMessageRow } from '../../src/components/lobby/LobbyClubMessageRow';
import { useClubMessageStore } from '../../src/stores/useClubMessageStore';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc } }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));

function Row({ club = 'club', viewer = 'agent' }) {
  const downline = useDownlineMessage(club, viewer);
  return (
    <LobbyClubMessageRow
      clubId={club}
      userId={viewer}
      message="Text 708-555-0101"
      downline={downline}
    />
  );
}
const answer = { ok: true, viewer: 'agent', can_edit: true, message: 'Text 312-555-0123' };
afterEach(() => {
  cleanup();
  rpc.mockReset();
  useClubMessageStore.setState({ downlineSave: null, editor: null });
});

it.each([
  { error: new Error('offline') },
  { data: { ...answer, viewer: 'other' } },
  { data: { ok: true, viewer: 'agent' } },
])('withholds unverified contacts and allows retry after a failed read', async (failure) => {
  rpc.mockResolvedValueOnce(failure).mockResolvedValueOnce({ data: answer });
  render(<Row />);
  expect(screen.queryByRole('link')).toBeNull();
  const retry = await screen.findByRole('button', { name: 'Retry' });
  expect(screen.queryByRole('link')).toBeNull();
  fireEvent.click(retry);
  expect((await screen.findByRole('link')).getAttribute('href')).toBe('sms:+13125550123');
  fireEvent.click(screen.getByRole('button', { name: 'Edit Club Message' }));
  expect(useClubMessageStore.getState().editor?.downlineViewer).toBe('agent');
});

it('applies only matching saves and never lets a late read overwrite an edit or inherited contact', async () => {
  let finish!: (value: unknown) => void;
  rpc
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      })
    )
    .mockResolvedValueOnce({
      data: { ...answer, message: null, viewer: 'player', can_edit: false },
    });
  const view = render(<Row />);
  const save = useClubMessageStore.getState().recordDownline;
  act(() => {
    save('other', answer);
    save('club', { ...answer, viewer: 'other' });
  });
  expect(screen.queryByRole('link')).toBeNull();
  act(() => save('club', answer));
  await act(async () => {
    finish({ data: { ...answer, message: null } });
  });
  expect(screen.getByRole('link').getAttribute('href')).toBe('sms:+13125550123');
  act(() => save('club', { ...answer, message: 'Text 773-555-0111' }));
  expect(screen.getByRole('link').getAttribute('href')).toBe('sms:+17735550111');
  view.rerender(<Row club="next" viewer="player" />);
  expect(screen.queryByRole('link')).toBeNull();
  expect((await screen.findByRole('link')).getAttribute('href')).toBe('sms:+17085550101');
  expect(screen.queryByRole('button')).toBeNull();
});
