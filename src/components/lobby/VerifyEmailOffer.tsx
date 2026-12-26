import { useEffect, useRef, useState } from 'react';
import { supabase } from '../../lib/supabase';

/** Asks the site to mail this account its verification link. The link itself
 *  verifies the email, and the database pays any referral it completes. */
export default function VerifyEmailOffer({ onTap }: { onTap: () => void }) {
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const [message, setMessage] = useState('Finish Your Signup. We Will Email You A Link To Tap.');
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  async function send() {
    if (state === 'sending') return;
    setState('sending');
    onTap();
    let sent = false;
    let words = 'The Email Could Not Be Sent. Please Try Again.';
    try {
      const { data, error } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      if (error || !token) throw error ?? new Error('Signed Out');
      const res = await fetch('/api/email/verify-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action: 'resend' }),
      });
      const answer = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        emailMasked?: string;
      } | null;
      sent = res.ok && answer?.ok === true;
      if (sent) words = `Check ${answer?.emailMasked || 'Your Email'} And Tap The Link Inside`;
      else if (answer?.error) words = answer.error;
    } catch {
      /* The words above already say what to do. */
    }
    if (!live.current) return;
    setState(sent ? 'sent' : 'idle');
    setMessage(words);
  }
  return (
    <button
      type="button"
      data-find="verify_email"
      disabled={state === 'sending'}
      onClick={() => void send()}
    >
      {state === 'sent' ? 'Send The Email Again' : 'Verify Your Email'}
      <small role="status">{state === 'sending' ? 'Sending Your Email' : message}</small>
    </button>
  );
}
