import React, { useEffect, useRef } from 'react';
import type { DealFrame } from '../table/DealAnimation';
import { reportError } from '../../utils/errorReporter';
import './table.css';

type Props = {
  kind: 'wheel' | 'stamp' | 'burst' | 'chips' | 'pitch';
  value?: string;
  frame?: DealFrame;
  url?: string;
};
export function TableEffect({ kind, value, frame, url }: Props) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !el.parentElement || !window.WebGL2RenderingContext) return;
    const parent = el.parentElement;
    const epoch = performance.now();
    let cancelled = false,
      clear: (() => void) | undefined;
    void import('./table.js')
      .then(({ bezel, flash, winning, pitch }) => {
        if (cancelled || !el.isConnected) return;
        switch (kind) {
          case 'wheel':
            bezel(el);
            break;
          case 'burst': {
            const label = parent.querySelector('.sw__seg--winner .sw__seg-label');
            if (label) {
              const a = label.getBoundingClientRect(),
                b = parent.getBoundingClientRect();
              el.style.inset =
                a.y + a.height / 2 - b.y + 'px auto auto ' + (a.x + a.width / 2 - b.x) + 'px';
              flash(el, 50, 100);
            } else flash(el, 46, 190);
            break;
          }
          case 'stamp':
            flash(el, 36, 98, 936, true);
            parent.animate([{ rotate: 'y -60deg' }, { rotate: 'y 0deg' }], {
              delay: 900,
              duration: 200,
            });
            break;
          case 'chips':
            if (value) {
              const avatar = parent.querySelector('.seat__avatar');
              if (!avatar) return;
              const a = avatar.getBoundingClientRect(),
                b = parent.getBoundingClientRect();
              el.style.left =
                ((a.left + a.width / 2 - b.left) * parent.offsetWidth) / b.width + 'px';
              el.style.top =
                ((a.top + a.height / 2 - b.top) * parent.offsetHeight) / b.height + 'px';
              clear = winning(el, value, epoch);
              el.classList.add('motion-loaded');
            }
            break;
          case 'pitch':
            if (frame && url) clear = pitch(el, frame, url, epoch);
        }
      })
      .catch((e) => reportError(e, 'Table motion ' + kind));
    return () => {
      cancelled = true;
      clear?.();
      el.replaceChildren();
      el.classList.remove('motion-loaded');
    };
  }, [frame, kind, value, url]);
  return <span aria-hidden="true" ref={ref} className={'arena-fx arena-fx-' + kind} />;
}
