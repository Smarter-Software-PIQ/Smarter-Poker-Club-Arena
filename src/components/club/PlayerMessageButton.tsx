import { useLayoutEffect, useRef, useState } from 'react';
import { publicOrigin } from '../../lib/appBase';
import { getFreshAccessToken } from '../../lib/authToken';
import Modal from '../common/Modal';
import { requestForDockActor } from '../messenger/dock/bindDockRequest.mjs';
import {
  createMessengerSendOperation,
  conversationRefusal,
  messengerOperationMessage,
  performMessengerSend,
  restoreMessengerSendOperations,
} from '../messenger/dock/messengerSendOperation.mjs';
import { rosterLookup } from './rosterLookup';
import styles from './PlayerMessageButton.module.css';

export type Recipient = { playerId: string; name: string };
export type OpenPlayerMessage = (recipient: Recipient) => void;

export function PlayerMessageButton({
  viewerId,
  playerId,
  name,
  onMessage,
}: {
  viewerId?: string;
  playerId: string | null;
  name: string;
  onMessage: OpenPlayerMessage;
}) {
  if (!viewerId || !playerId || viewerId.toLowerCase() === playerId.toLowerCase()) return null;
  return (
    <button
      type="button"
      className="player-message"
      aria-label={`Message ${name}`}
      aria-haspopup="dialog"
      onClick={(event) => {
        event.stopPropagation();
        onMessage({ playerId, name });
      }}
    >
      Message
    </button>
  );
}

export function PlayerComposer({
  actor,
  recipient,
  close,
}: {
  actor: string;
  recipient: Recipient;
  close: () => void;
}) {
  const [text, setText] = useState('');
  const [phase, setPhase] = useState<
    'draft' | 'sending' | 'unavailable' | 'storage' | 'unknown' | 'sent'
  >('draft');
  const active = useRef(false);
  const [refusal, setRefusal] = useState('');
  const sending = useRef(false);
  const pending = useRef<ReturnType<typeof createMessengerSendOperation> | null>(null);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const busy = phase === 'sending';
  async function send() {
    const content = text.trim();
    if (!content || refusal || sending.current || phase === 'sent' || !active.current) return;
    sending.current = true;
    setPhase('sending');
    const currentActor = () => (active.current ? actor : null);
    const post = (path: string, body: string) =>
      requestForDockActor(
        publicOrigin() + '/api/messenger/' + path,
        { actorId: actor, currentActor, method: 'POST', body },
        () => rosterLookup(getFreshAccessToken())
      );
    // A restored request may already have reached Messenger. Keep its identity
    // even when the device cannot persist a retry.
    let mayHaveSent = !!pending.current;
    let checkingStorage = false;
    try {
      if (!pending.current) {
        const response = await post(
          'start-conversation',
          JSON.stringify({ otherUserId: recipient.playerId })
        );
        const result = await response.json();
        if (!active.current) return;
        if (!response.ok || result.success !== true || !result.conversationId) {
          setRefusal(conversationRefusal(response, result) || '');
          setPhase('unavailable');
          return;
        }
        const conversationId = result.conversationId;
        checkingStorage = true;
        const restored = restoreMessengerSendOperations(window.localStorage, actor).find(
          (op: { conversationId: string; body: string }) => {
            if (op.conversationId !== conversationId) return false;
            const payload = JSON.parse(op.body);
            return (
              payload.message_type === 'text' &&
              !payload.media_metadata &&
              payload.content === content
            );
          }
        );
        mayHaveSent = !!restored;
        checkingStorage = false;
        pending.current =
          restored ?? createMessengerSendOperation({ actorId: actor, conversationId, content });
      }
      checkingStorage = true;
      const receipt = await performMessengerSend(pending.current, {
        storage: window.localStorage,
        currentActor,
        send: (body: string) => post('send-message', body),
        changed: () => {
          // Messenger calls this only after persisting the operation.
          mayHaveSent = true;
        },
      });
      if (active.current) {
        if (!receipt) setRefusal(messengerOperationMessage(pending.current).sendProblem || '');
        setPhase(receipt ? 'sent' : 'unknown');
      }
    } catch {
      if (!mayHaveSent) pending.current = null;
      if (active.current)
        setPhase(mayHaveSent ? 'unknown' : checkingStorage ? 'storage' : 'unavailable');
    } finally {
      sending.current = false;
    }
  }
  return (
    <Modal
      isOpen
      title={`Message ${recipient.name}`}
      size="small"
      onClose={close}
      closeOnOverlay={false}
      closeOnEscape={!busy}
      showCloseButton={false}
    >
      <div className={styles.composer}>
        {phase === 'sent' ? (
          <>
            <p role="status">Message Sent Through Messenger</p>
            <button type="button" onClick={close}>
              Done
            </button>
          </>
        ) : (
          <>
            <textarea
              aria-label="Message"
              rows={4}
              maxLength={2000}
              placeholder="Write A Message"
              readOnly={busy || phase === 'unknown' || !!refusal}
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
            {refusal && <p role="alert">{refusal}</p>}
            {!refusal && phase === 'unavailable' && (
              <p role="alert">Could Not Open This Conversation. Please Try Again.</p>
            )}
            {phase === 'storage' && (
              <p role="alert">
                Message Not Sent. Check Browser Storage And Pending Messages, Then Try Again.
              </p>
            )}
            {!refusal && phase === 'unknown' && (
              <p role="alert">Delivery Unconfirmed. Retry The Same Message To Check Its Status.</p>
            )}
            <div className={styles.actions}>
              <button type="button" disabled={busy} onClick={close}>
                Close
              </button>
              {!refusal && (
                <button type="button" disabled={busy || !text.trim()} onClick={() => void send()}>
                  {busy ? 'Sending...' : phase === 'unknown' ? 'Retry Same Message' : 'Send'}
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
