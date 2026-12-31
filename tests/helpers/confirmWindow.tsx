import { act, fireEvent, render, screen } from '@testing-library/react';
import { ConfirmHost, confirmDialog } from '../../src/components/common/confirmDialog';

/**
 * The confirm window loads after the first screen. A file that tests what the window does calls this
 * in beforeAll, so its questions are drawn at once, as they are for a player on a loaded page. The
 * moment before the window is here is tests/a-question-waits-for-its-window.law.test.tsx.
 */
export async function confirmWindowIsHere(): Promise<void> {
  const { unmount } = render(<ConfirmHost />);
  let answer!: Promise<boolean>;
  act(() => {
    answer = confirmDialog({ message: 'Ready?' });
  });
  fireEvent.click(await screen.findByRole('button', { name: /cancel/i }, { timeout: 20_000 }));
  await answer;
  unmount();
}
