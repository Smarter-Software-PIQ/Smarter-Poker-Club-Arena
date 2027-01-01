import { useEffect, useRef, useState } from 'react';
import { getFreshAccessToken } from '../../lib/authToken';
import { publicOrigin } from '../../lib/appBase';
import { requestForDockActor } from '../messenger/dock/bindDockRequest.mjs';
import {
  createMessengerSendOperation,
  conversationRefusal,
  messengerOperationMessage,
  performMessengerSend,
  restoreMessengerSendOperations,
} from '../messenger/dock/messengerSendOperation.mjs';
import { promoDraft } from '../../utils/promoStatusFacts';
import type { PromoStatus } from '../../services/PromoStatusService';

export function PromoMessage({
  status,
  actor,
  name,
}: {
  status: PromoStatus;
  actor: string;
  name: string;
}) {
  const [text, setText] = useState(() => promoDraft(status));
  const [phase, setPhase] = useState<'draft' | 'sending' | 'sent' | 'unknown'>('draft');
  const [refusal, setRefusal] = useState('');
  const sending = useRef(false);
  const current = useRef<string | null>(actor);
  useEffect(() => {
    current.current = actor;
    return () => {
      current.current = null;
    };
  }, [actor]);
  if (actor === status.userId || !status.verified || status.available_now == null) return null;
  async function send() {
    if (refusal || sending.current || !text.trim() || phase === 'sent') return;
    sending.current = true;
    setPhase('sending');
    const currentActor = () => current.current;
    const post = (path: string, body: string) =>
      requestForDockActor(
        publicOrigin() + '/api/messenger/' + path,
        { actorId: actor, currentActor, method: 'POST', body },
        getFreshAccessToken
      );
    try {
      const start = await post(
        'start-conversation',
        JSON.stringify({ otherUserId: status.userId })
      );
      const result = await start.json();
      const problem = conversationRefusal(start, result);
      if (problem && currentActor() === actor) {
        setRefusal(problem);
        setPhase('draft');
        return;
      }
      if (
        !start.ok ||
        result.success !== true ||
        !result.conversationId ||
        currentActor() !== actor
      )
        throw new Error('Conversation Unavailable');
      const conversationId = result.conversationId;
      const content = text.trim();
      const operation =
        restoreMessengerSendOperations(window.localStorage, actor).find(
          (op: { conversationId: string; body: string }) =>
            op.conversationId === conversationId && JSON.parse(op.body).content === content
        ) ?? createMessengerSendOperation({ actorId: actor, conversationId, content });
      await performMessengerSend(operation, {
        storage: window.localStorage,
        currentActor,
        send: (body: string) => post('send-message', body),
        changed: () => {},
      });
      if (!operation.receipt) {
        if (currentActor() === actor)
          setRefusal(messengerOperationMessage(operation).sendProblem || '');
        throw new Error('Message Not Confirmed');
      }
      if (currentActor() === actor) setPhase('sent');
    } catch {
      if (currentActor() === actor) setPhase('unknown');
    } finally {
      sending.current = false;
    }
  }
  return (
    <details>
      <summary>Message Player</summary>
      <label>
        Review Message To {name}
        <textarea
          maxLength={2000}
          rows={8}
          readOnly={phase !== 'draft' || !!refusal}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      {refusal ? (
        <p role="alert">{refusal}</p>
      ) : phase === 'sent' ? (
        <p role="status">Message Sent In Messenger</p>
      ) : (
        <>
          {phase === 'unknown' && (
            <p role="alert">Delivery Unconfirmed. Check Messenger Before Retrying.</p>
          )}
          <button
            type="button"
            disabled={phase === 'sending' || !text.trim()}
            onClick={() => void send()}
          >
            {phase === 'sending'
              ? 'Sending...'
              : phase === 'unknown'
                ? 'Retry Same Message'
                : 'Send In Messenger'}
          </button>
        </>
      )}
    </details>
  );
}
