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

function defaultSubscribeSignOut(onSignOut: () => void): () => void {
  try {
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' || !session?.user?.id) {
        onSignOut();
      }
    });
    return () => {
      try {
        data?.subscription?.unsubscribe();
      } catch {
        /* ignore teardown errors */
      }
    };
  } catch {
    return () => {};
  }
}

export function askForSecondFactor(
  mfa: MfaApi = supabase.auth.mfa as unknown as MfaApi,
  subscribeSignOut: (onSignOut: () => void) => () => void = defaultSubscribeSignOut
): Promise<string | null> {
  if (typeof document === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    const host = document.createElement('div');
    host.setAttribute('data-second-factor-host', '');
    document.body.appendChild(host);
    const root = createRoot(host);
    let settled = false;
    let unsubscribe = () => {};
    const done = (token: string | null) => {
      if (settled) return;
      settled = true;
      unsubscribe();
      // Unmount after this render pass finishes.
      queueMicrotask(() => {
        root.unmount();
        host.remove();
      });
      resolve(token);
    };
    unsubscribe = subscribeSignOut(() => done(null));
    root.render(
      <ConsoleSkinProvider value="smarterdesign">
        <SecondFactorDialog mfa={mfa} purpose="step-up" onDone={done} />
      </ConsoleSkinProvider>
    );
  });
}
