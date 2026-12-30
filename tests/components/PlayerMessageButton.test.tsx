import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { usePlayerMessage } from '../../src/components/club/usePlayerMessage';
import { PlayerMessageButton } from '../../src/components/club/PlayerMessageButton';

const actor = '00000000-0000-4000-8000-000000000001';
const peer = '00000000-0000-4000-8000-000000000002';
const conversationId = '00000000-0000-4000-8000-000000000004';
vi.mock('../../src/lib/appBase', () => ({ publicOrigin: () => location.origin }));
vi.mock('../../src/lib/authToken', () => ({
  getFreshAccessToken: async () => '.' + btoa(JSON.stringify({ sub: actor })) + '.',
}));
function Roster({ club = 'a' }: { club?: string }) {
  const { openMessage, composer } = usePlayerMessage(actor, club);
  return (
    <>
      {composer}
      <PlayerMessageButton viewerId={actor} playerId={peer} name="River" onMessage={openMessage} />
    </>
  );
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it('sends in place with one immutable Messenger request through a lost receipt and retry', async () => {
  const bodies: string[] = [];
  const network = vi.fn(async (url: string, options: RequestInit) => {
    if (url.endsWith('/api/messenger/start-conversation')) {
      expect(JSON.parse(String(options.body))).toEqual({ otherUserId: peer });
      return Response.json({ success: true, conversationId });
    }
    expect(url).toBe(location.origin + '/api/messenger/send-message');
    bodies.push(String(options.body));
    if (bodies.length === 1) throw new Error('Lost receipt');
    return Response.json({
      success: true,
      msgId: peer,
      requestId: JSON.parse(bodies[0]).requestId,
      replayed: true,
    });
  });
  vi.stubGlobal('fetch', network);
  render(<Roster />);
  fireEvent.click(screen.getByRole('button', { name: 'Message River' }));
  const send = screen.getByRole('button', { name: 'Send' });
  expect(send).toBeDisabled();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: ' Hello ' } });
  expect(network).not.toHaveBeenCalled();
  fireEvent.click(send);
  fireEvent.click(send);
  fireEvent.click(await screen.findByText('Retry Same Message'));
  expect(await screen.findByText('Message Sent Through Messenger')).toBeInTheDocument();
  expect(network).toHaveBeenCalledTimes(3);
  expect(bodies[1]).toBe(bodies[0]);
  expect(JSON.parse(bodies[0])).toMatchObject({
    conversationId,
    content: 'Hello',
    message_type: 'text',
  });
  fireEvent.click(screen.getByText('Done'));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('retires the composer when the club changes during conversation lookup', async () => {
  let finish!: (response: Response) => void;
  const network = vi.fn(
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      })
  );
  vi.stubGlobal('fetch', network);
  const view = render(<Roster />);
  fireEvent.click(screen.getByText('Message'));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Hello' } });
  await act(async () => {
    fireEvent.click(screen.getByText('Send'));
  });
  view.rerender(<Roster club="b" />);
  await act(async () => {
    finish(Response.json({ success: true, conversationId }));
  });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(network).toHaveBeenCalledTimes(1);
});

it.each([403, 404, 409])(
  'keeps the text without prompting another send after a %i refusal',
  async (status) => {
    const network = vi.fn(async (url: string) => {
      if (status === 409 && url.endsWith('/start-conversation')) {
        return Response.json({ success: true, conversationId });
      }
      return Response.json({ success: false, code: 'already_welcomed' }, { status });
    });
    vi.stubGlobal('fetch', network);
    render(<Roster />);
    fireEvent.click(screen.getByText('Message'));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Welcome' } });
    fireEvent.click(screen.getByText('Send'));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      status === 409 ? /already been welcomed/i : /conversation/i
    );
    expect(screen.queryByText(/Retry Same Message|^Send$/)).toBeNull();
    expect(screen.getByRole('textbox')).toHaveValue('Welcome');
    expect(network).toHaveBeenCalledTimes(status === 409 ? 2 : 1);
  }
);
