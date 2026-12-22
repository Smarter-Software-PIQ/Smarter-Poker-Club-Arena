import { useCallback, useEffect, useRef, useState } from 'react';
import { classifyMediaAddress, isStaleSource, signAttachment } from './dockPrivateMedia.mjs';
import { dockAttachmentSources } from './dockChatPacing.mjs';

/**
 * The source a dock attachment is drawn from. `ref` goes on the element shown
 * while `status` is 'pending': a private source is asked for only once that
 * element is near the visible part of the chat, so opening a chat full of
 * photos asks for the few on screen.
 *
 * A loaded photo keeps working after its link ends, so nothing is renewed on a
 * timer. `renew()` gets a new link when an element needs one: it answers true
 * and asks when the link is at its end, false when the link is still good. The
 * old source stays in place until the new one arrives, so an open viewer or a
 * video position is kept.
 */
export function useDockAttachment(
  value,
  { services, actorId, identity, sources = dockAttachmentSources }
) {
  const { kind } = classifyMediaAddress(value);
  const signed = kind === 'private' || kind === 'earlier';
  const ref = useRef(null);
  const [near, setNear] = useState(false);
  const [asked, setAsked] = useState(0);
  const [answer, setAnswer] = useState({ value: null, source: null });

  useEffect(() => {
    if (!signed || near) return undefined;
    const node = ref.current;
    if (!node || typeof IntersectionObserver !== 'function') {
      setNear(true);
      return undefined;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNear(true);
      },
      { root: node.closest('.dock-chat-messages'), rootMargin: '400px 0px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [signed, near]);

  useEffect(() => {
    if (!signed || !near) return undefined;
    return sources.ask({
      value,
      actorId,
      sign: (address) =>
        signAttachment(address, { services, actorId, currentActor: () => identity.current }),
      onAnswer: (source) => setAnswer({ value, source }),
    });
  }, [signed, near, asked, value, actorId, services, identity, sources]);

  const source = answer.value === value ? answer.source : null;
  const renew = useCallback(() => {
    if (!signed || (source && !isStaleSource(source))) return false;
    if (!source) setAnswer({ value: null, source: null });
    setAsked((n) => n + 1);
    return true;
  }, [signed, source]);

  if (!signed) {
    const src = kind === 'outside' ? value : null;
    return { ref, src, status: src ? 'ready' : 'unavailable', renew };
  }
  const status = answer.value !== value ? 'pending' : source ? 'ready' : 'unavailable';
  return { ref, src: source?.src || null, status, renew };
}
