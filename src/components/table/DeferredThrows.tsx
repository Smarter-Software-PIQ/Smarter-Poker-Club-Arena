import { useEffect, useState, type ComponentProps } from 'react';
import {
  importWithRetry,
  isChunkLoadError,
  reportExhaustedChunkLoad,
} from '../../utils/lazyWithRetry';

const loadThrows = () => import('./ThrowAnimation');
type Player = Awaited<ReturnType<typeof loadThrows>>['ThrowAnimationContainer'];

// A reaction can arrive just as the transport goes offline. This optional
// asset must never replace the document and its live socket to recover.
export function ThrowAnimationContainer(props: ComponentProps<Player>) {
  const { events, onEventComplete } = props;
  const [Renderer, setRenderer] = useState<Player | 'unavailable' | null>(null);
  const pending = events.length > 0;

  useEffect(() => {
    if (!pending || Renderer) return;
    let current = true;
    const start = () => {
      void importWithRetry(loadThrows).then(
        (module) => {
          if (current) setRenderer(() => module.ThrowAnimationContainer);
        },
        (error) => {
          if (!current) return;
          if (isChunkLoadError(error)) reportExhaustedChunkLoad(error, 'table-throws');
          else console.error('[table-throws] Cannot load the animation player', error);
          setRenderer('unavailable');
        }
      );
    };
    if (navigator.onLine === false) window.addEventListener('online', start, { once: true });
    else start();
    return () => {
      current = false;
      window.removeEventListener('online', start);
    };
  }, [pending, Renderer]);

  useEffect(() => {
    if (Renderer !== 'unavailable') return;
    // Retire through the same idempotent completion path as hidden tables.
    // Drain the backlog too, then let the next fresh batch load normally.
    if (!events.length) setRenderer(null);
    for (const event of events) onEventComplete(event.id);
  }, [Renderer, events, onEventComplete]);

  return typeof Renderer === 'function' ? <Renderer {...props} /> : null;
}
