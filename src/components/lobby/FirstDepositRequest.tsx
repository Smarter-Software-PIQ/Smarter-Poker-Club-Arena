import { useState } from 'react';
import { supabase } from '../../lib/supabase';
import { reportError } from '../../utils/errorReporter';

/** A deliberate Messenger request, separate from opening a native SMS draft. */
export default function FirstDepositRequest({
  clubId,
  campaignId,
}: {
  clubId: string;
  campaignId: string;
}) {
  const [state, setState] = useState<'ready' | 'sending' | 'sent' | 'error'>('ready');
  async function send() {
    setState('sending');
    try {
      const { data, error } = await supabase.rpc('fn_club_promo_deposit_request', {
        p_club_id: clubId,
        p_campaign_id: campaignId,
      });
      if (error) throw error;
      setState(data?.recorded === true && data?.messaged === true ? 'sent' : 'error');
    } catch (error) {
      setState('error');
      reportError(error, 'FirstDepositRequest.send');
    }
  }
  return (
    <div aria-live="polite" style={{ width: '100%', textAlign: 'center' }}>
      <button
        type="button"
        disabled={state === 'sending' || state === 'sent'}
        onClick={send}
        style={{
          width: '100%',
          minHeight: 44,
          borderRadius: 10,
          border: '1px solid #b4d5ee',
          background: 'linear-gradient(#176ac5,#063677)',
          color: '#fff',
          fontSize: 15,
          fontWeight: 600,
          cursor: 'pointer',
        }}
      >
        {state === 'sent'
          ? 'Request Sent In Messenger'
          : state === 'sending'
            ? 'Sending…'
            : state === 'error'
              ? 'Retry Bonus Request'
              : 'Request Bonus In Messenger'}
      </button>
      {state === 'error' && (
        <p role="alert">Couldn’t confirm delivery. Check Messenger or text your host.</p>
      )}
    </div>
  );
}
