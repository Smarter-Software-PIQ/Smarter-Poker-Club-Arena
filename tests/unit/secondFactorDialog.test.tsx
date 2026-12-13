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

  it('offers Copy Key, safe otpauth:// app link, paste-friendly spaced code input, and discards unverified factor on Cancel', async () => {
    const writeText = vi.fn(async () => {});
    const origClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    try {
      const mfa = fakeMfa({ verified: false });
      const onDone = vi.fn();
      render(<SecondFactorDialog mfa={mfa} purpose="enrol" onDone={onDone} />);

      await screen.findByAltText('Two-Factor Setup QR Code');
      const link = screen.getByRole('link', { name: 'Open Authenticator App' });
      expect(link.getAttribute('href')).toBe('otpauth://x');

      // Copy Key copies the ungrouped secret and shows Copied feedback
      fireEvent.click(screen.getByRole('button', { name: 'Copy Key' }));
      await waitFor(() => expect(writeText).toHaveBeenCalledWith('ABCDEFGHIJKLMNOP'));
      expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();

      // Pasting a formatted 6-digit code ("123 456") is not truncated at 6 chars before normalization
      const input = screen.getByLabelText('6 Digit Code') as HTMLInputElement;
      expect(input.maxLength).toBeGreaterThan(6);
      fireEvent.change(input, { target: { value: '123 456' } });
      expect(input.value).toBe('123456');

      // Cancelling cleans up the unverified newly enrolled factor
      fireEvent.click(screen.getAllByRole('button', { name: 'Cancel' })[0]);
      expect(onDone).toHaveBeenCalledWith(null);
      await waitFor(() => expect(mfa.unenroll).toHaveBeenCalledWith({ factorId: 'f-new' }));
    } finally {
      if (origClipboard) {
        Object.defineProperty(navigator, 'clipboard', origClipboard);
      } else {
        delete (navigator as unknown as Record<string, unknown>).clipboard;
      }
    }
  });

  it('omits Open Authenticator App link for unsafe non-otpauth URIs and handles missing clipboard', async () => {
    const origClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    try {
      const mfa = fakeMfa({ verified: false });
      mfa.enroll.mockResolvedValueOnce({
        data: {
          id: 'f-unsafe',
          totp: {
            qr_code: '<svg/>',
            secret: 'ABCDEFGHIJKLMNOP',
            uri: 'javascript:alert(1)',
          },
        },
        error: null,
      });
      render(<SecondFactorDialog mfa={mfa} purpose="enrol" onDone={vi.fn()} />);
      await screen.findByLabelText('Manual Key');
      expect(screen.queryByRole('link', { name: 'Open Authenticator App' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Copy Key' }));
      expect(await screen.findByRole('status')).toHaveTextContent(
        'Copy Unavailable. Select Key Above.'
      );
    } finally {
      if (origClipboard) {
        Object.defineProperty(navigator, 'clipboard', origClipboard);
      } else {
        delete (navigator as unknown as Record<string, unknown>).clipboard;
      }
    }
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

  it('supports self-service Turn Off (with step-up when aal1) and hides Turn Off when required by club rule', async () => {
    let on = true;
    const readStatus = vi.fn(async () => ({
      signed_in: true,
      staff: true,
      has_verified_factor: on,
      aal: 'aal1' as const,
      required: false,
    }));
    const mfa = fakeMfa({ verified: true });
    mfa.unenroll.mockImplementationOnce(async () => {
      on = false;
      return { data: {}, error: null };
    });
    const view = render(<SecondFactorSettings readStatus={readStatus} mfa={mfa} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Turn Off Two-Factor' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Turn Off' }));
    await screen.findByText('Confirm It Is You');
    typeCode('123456');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm And Continue' }));

    expect(await screen.findByText('Two-Factor Is Off For Your Account')).toBeInTheDocument();
    expect(mfa.unenroll).toHaveBeenCalledWith({ factorId: 'f-verified' });
    view.unmount();

    // When club rule requires 2FA, Turn Off is hidden while Switch Authenticator App stays available
    const reqView = render(
      <SecondFactorSettings
        readStatus={async () => ({
          signed_in: true,
          staff: true,
          has_verified_factor: true,
          aal: 'aal2',
          required: true,
        })}
        mfa={fakeMfa({ verified: true })}
      />
    );
    expect(await screen.findByRole('button', { name: 'Switch Authenticator App' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Turn Off Two-Factor' })).toBeNull();
    expect(
      screen.getByText('Two-Factor Is Required By Your Club Rule And Cannot Be Turned Off Here.')
    ).toBeInTheDocument();
    reqView.unmount();
  });

  it('supports Switch Authenticator App (aal2 -> unenroll -> enrol new) and resets to loading on Retry', async () => {
    let verified = true;
    const mfa = fakeMfa({ verified: true });
    mfa.listFactors.mockImplementation(async () => ({
      data: {
        all: verified ? [{ id: 'f-old', factor_type: 'totp', status: 'verified' }] : [],
      },
      error: null,
    }));
    mfa.unenroll.mockImplementation(async () => {
      verified = false;
      return { data: {}, error: null };
    });
    let failFirst = true;
    const readStatus = vi.fn(async () => {
      if (failFirst) {
        failFirst = false;
        throw new Error('offline');
      }
      return {
        signed_in: true,
        staff: true,
        has_verified_factor: true,
        aal: 'aal2' as const,
        required: false,
      };
    });

    render(<SecondFactorSettings readStatus={readStatus} mfa={mfa} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Try Again' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Switch Authenticator App' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Switch' }));

    // Unenrolls old factor and opens fresh enrolment QR immediately (already aal2)
    await screen.findByAltText('Two-Factor Setup QR Code');
    expect(mfa.unenroll).toHaveBeenCalledWith({ factorId: 'f-old' });
    verified = true;
    typeCode('123456');
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Turn On Two-Factor' }));
    expect(await screen.findByText('Authenticator App Updated')).toBeInTheDocument();
  });
});
