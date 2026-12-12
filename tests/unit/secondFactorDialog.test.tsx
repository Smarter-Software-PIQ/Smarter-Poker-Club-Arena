/**
 * THE STEP-UP AND ENROLMENT DIALOG (2026-12-11).
 *
 * An enrolled staff member is asked for the code; a wrong code shows the
 * refusal and hands back nothing (so nothing is retried); the right code hands
 * back the aal2 token once. An account with no factor is offered enrolment:
 * QR code, manual key, then a code that turns the factor on.
 */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { SecondFactorDialog } from '../../src/components/security/SecondFactorDialog';
import { SecondFactorSettings } from '../../src/components/security/SecondFactorSettings';
import type { MfaApi } from '../../src/lib/secondFactor/totp';

function fakeMfa(opts: { verified?: boolean; goodCode?: string } = {}) {
  const good = opts.goodCode || '123456';
  const mfa = {
    listFactors: vi.fn(async () => ({
      data: {
        all: opts.verified
          ? [{ id: 'f-verified', factor_type: 'totp', status: 'verified' }]
          : [{ id: 'f-stale', factor_type: 'totp', status: 'unverified' }],
      },
      error: null,
    })),
    challenge: vi.fn(async () => ({ data: { id: 'ch-1' }, error: null })),
    verify: vi.fn(async ({ code }: { code: string }) =>
      code === good
        ? { data: { access_token: 'aal2-token' }, error: null }
        : { data: null, error: { message: 'Invalid TOTP code entered' } }
    ),
    enroll: vi.fn(async () => ({
      data: {
        id: 'f-new',
        totp: {
          qr_code: 'data:image/svg+xml;utf-8,<svg fill="#fff"/>',
          secret: 'ABCDEFGHIJKLMNOP',
          uri: 'otpauth://x',
        },
      },
      error: null,
    })),
    unenroll: vi.fn(async () => ({ data: {}, error: null })),
  };
  return mfa as typeof mfa & MfaApi;
}

const typeCode = (value: string) =>
  fireEvent.change(screen.getByLabelText('6 Digit Code'), { target: { value } });

describe('SecondFactorDialog', () => {
  it('enrolled: a wrong code is refused and nothing is handed back; the right code hands back aal2 once', async () => {
    const mfa = fakeMfa({ verified: true });
    const onDone = vi.fn();
    render(<SecondFactorDialog mfa={mfa} purpose="step-up" onDone={onDone} />);

    await screen.findByText('Confirm It Is You');
    typeCode('999999');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm And Continue' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That Code Did Not Match');
    expect(onDone).not.toHaveBeenCalled();
    expect(mfa.enroll).not.toHaveBeenCalled();

    typeCode('123456');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm And Continue' }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith('aal2-token'));
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(mfa.verify).toHaveBeenLastCalledWith({
      factorId: 'f-verified',
      challengeId: 'ch-1',
      code: '123456',
    });
  });

  it('not enrolled: a staff door is explained, then enrolment shows the QR code and manual key and finishes on a good code', async () => {
    const mfa = fakeMfa({ verified: false });
    const onDone = vi.fn();
    render(<SecondFactorDialog mfa={mfa} purpose="step-up" onDone={onDone} />);

    await screen.findByText('Two-Factor Needed');
    fireEvent.click(screen.getByRole('button', { name: 'Set Up Two-Factor' }));

    const qr = await screen.findByAltText('Two-Factor Setup QR Code');
    // the '#' in the SVG is escaped, so the data URL is not cut at a fragment
    expect(qr.getAttribute('src')).toBe(
      `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg fill="#fff"/>')}`
    );
    expect(screen.getByLabelText('Manual Key')).toHaveTextContent('ABCD EFGH IJKL MNOP');
    expect(mfa.unenroll).toHaveBeenCalledWith({ factorId: 'f-stale' });
    expect(mfa.enroll).toHaveBeenCalledWith(expect.objectContaining({ factorType: 'totp' }));

    typeCode('123456');
    fireEvent.click(screen.getByRole('button', { name: 'Turn On And Continue' }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith('aal2-token'));
    expect(mfa.verify).toHaveBeenCalledWith({
      factorId: 'f-new',
      challengeId: 'ch-1',
      code: '123456',
    });
  });

  it('Cancel hands back null', async () => {
    const onDone = vi.fn();
    render(
      <SecondFactorDialog mfa={fakeMfa({ verified: true })} purpose="step-up" onDone={onDone} />
    );
    await screen.findByText('Confirm It Is You');
    fireEvent.click(screen.getAllByRole('button', { name: 'Cancel' })[0]);
    expect(onDone).toHaveBeenCalledWith(null);
  });

  it('recovers from a thrown verify/network error so the dialog never traps the user', async () => {
    const mfa = fakeMfa({ verified: true });
    mfa.challenge.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const onDone = vi.fn();
    render(<SecondFactorDialog mfa={mfa} purpose="step-up" onDone={onDone} />);

    await screen.findByText('Confirm It Is You');
    typeCode('123456');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm And Continue' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could Not Check That Code. Try Again.');
    expect(onDone).not.toHaveBeenCalled();

    // Busy lock is released: Escape and Cancel work again.
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onDone).toHaveBeenCalledWith(null);
  });

  it('cancelling during loading in enrol purpose never starts an orphaned TOTP enrolment', async () => {
    let resolveList!: (v: { data: { all: [] }; error: null }) => void;
    const mfa = fakeMfa({ verified: false });
    mfa.listFactors.mockImplementation(
      () =>
        new Promise((r) => {
          resolveList = r;
        })
    );
    const onDone = vi.fn();
    render(<SecondFactorDialog mfa={mfa} purpose="enrol" onDone={onDone} />);

    await screen.findByText('Checking Your Two-Factor Status');
    fireEvent.click(screen.getAllByRole('button', { name: 'Cancel' })[0]);
    expect(onDone).toHaveBeenCalledWith(null);

    resolveList({ data: { all: [] }, error: null });
    await new Promise((r) => setTimeout(r, 0));
    expect(mfa.enroll).not.toHaveBeenCalled();
    expect(mfa.unenroll).not.toHaveBeenCalled();
  });

  it('traps Tab focus inside the dialog', async () => {
    const mfa = fakeMfa({ verified: true });
    render(<SecondFactorDialog mfa={mfa} purpose="step-up" onDone={vi.fn()} />);
    await screen.findByText('Confirm It Is You');
    typeCode('123456');

    const dialog = screen.getByRole('dialog');
    const focusables = Array.from(
      dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]):not([tabindex="-1"])'
      )
    );
    expect(focusables.length).toBeGreaterThanOrEqual(2);
    const first = focusables[0];
    const last = focusables[focusables.length - 1];

    last.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(first);

    first.focus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
  });
});

describe('SecondFactorSettings', () => {
  it('shows nothing to an account with no staff role', async () => {
    const readStatus = vi.fn(async () => ({ signed_in: true, staff: false }));
    const { container } = render(<SecondFactorSettings readStatus={readStatus} mfa={fakeMfa()} />);
    await waitFor(() => expect(readStatus).toHaveBeenCalled());
    await waitFor(() => expect(container.querySelector('section')).toBeNull());
  });

  it('shows Off and offers enrolment to staff without a factor; On after setup', async () => {
    let on = false;
    const readStatus = vi.fn(async () => ({
      signed_in: true,
      staff: true,
      has_verified_factor: on,
      aal: on ? ('aal2' as const) : ('aal1' as const),
      required: false,
    }));
    const mfa = fakeMfa({ verified: false });
    render(<SecondFactorSettings readStatus={readStatus} mfa={mfa} />);

    expect(await screen.findByText('Off')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Turn On Two-Factor' }));
    await screen.findByAltText('Two-Factor Setup QR Code');
    on = true;
    typeCode('123456');
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Turn On Two-Factor' }));
    expect(await screen.findByText('On')).toBeTruthy();
    expect(screen.getByText('Two-Factor Is On For Your Account')).toBeTruthy();
  });
});
