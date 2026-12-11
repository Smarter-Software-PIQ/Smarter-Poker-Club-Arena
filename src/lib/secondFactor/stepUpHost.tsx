/**
 * Mounts the step-up dialog on demand, outside the routed tree, so a refusal
 * from any screen (the Cashier, Player Management, an agent dialog, a
 * service called from a hook) gets the same prompt without that screen
 * knowing about it. Loaded lazily by stepUpFetch.ts on the first P0428, so
 * none of this is in the entry bundle.
 *
 * It provides the #SmarterDesign console skin itself: this root is not under
 * App.tsx's ConsoleSkinProvider.
 */
import { createRoot } from 'react-dom/client';
import { supabase } from '../supabase';
import { ConsoleSkinProvider } from '../../components/console/consoleSkin';
import { SecondFactorDialog } from '../../components/security/SecondFactorDialog';
import type { MfaApi } from './totp';

export function askForSecondFactor(
  mfa: MfaApi = supabase.auth.mfa as unknown as MfaApi
): Promise<string | null> {
  if (typeof document === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    const host = document.createElement('div');
    host.setAttribute('data-second-factor-host', '');
    document.body.appendChild(host);
    const root = createRoot(host);
    const done = (token: string | null) => {
      // Unmount after this render pass finishes.
      queueMicrotask(() => {
        root.unmount();
        host.remove();
      });
      resolve(token);
    };
    root.render(
      <ConsoleSkinProvider value="smarterdesign">
        <SecondFactorDialog mfa={mfa} purpose="step-up" onDone={done} />
      </ConsoleSkinProvider>
    );
  });
}
