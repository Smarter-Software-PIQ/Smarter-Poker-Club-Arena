import { act, render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { ToastProvider } from '../../src/components/common/Toast';
import BusToastBridge from '../../src/components/common/BusToastBridge';

const bus = vi.hoisted(() => ({ send: (_payload: unknown) => {} }));
vi.mock('../../src/hooks/useMasterBusSubscription', () => ({
  useMasterBusSubscription: (event: string, receive: (payload: unknown) => void) => {
    if (event === 'SHOW_TOAST') bus.send = receive;
  },
}));

describe('the background bus cannot reintroduce retired notices', () => {
  it.each([false, true])('filters all severities, playing=%s', (playing) => {
    render(
      <ToastProvider playing={playing}>
        <BusToastBridge />
      </ToastProvider>
    );
    const onAction = vi.fn();
    act(() => {
      for (const severity of ['info', 'critical', 'warning', 'clock']) {
        for (const message of [
          'Slow Connection. Use The Pre-Action Buttons So Your Action Is Played On Time',
          'Your Connection Is Slow',
          '  slow  connection ',
          'Table Has Closed',
          'This Table Is No Longer Running',
          'This Table Is No Longer Open',
          'That Table Has Closed. You Keep Your Chair.',
          'Closed 2 Tables You Are No Longer Seated At.',
          'Challenge Complete: Play Ten Hands. Claim 10 Diamonds In Daily Challenges.',
          'Daily Challenge Completed',
          'Achievement Unlocked',
          'Milestone Unlocked',
        ]) {
          bus.send({ severity, message, actionLabel: 'Open', onAction });
        }
      }
    });
    expect(document.querySelector('.toast')).toBeNull();
    act(() => bus.send({ severity: 'warning', message: 'Could Not Close The Table' }));
    expect(screen.getByText('Could Not Close The Table')).toBeTruthy();
    expect(onAction).not.toHaveBeenCalled();
  });
});
