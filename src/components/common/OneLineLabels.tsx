/**
 * TOURNAMENT RULE LABELS ON ONE LINE, ALWAYS.
 * Dan, 2026-12-28, on the picture of the row: "YES THATS HOW IT SHOULD BE, ONE
 * LINE, NEVER STACKED". The row never wraps, scrolls or cuts a label off. It
 * gives way in this order: smaller type down to MIN_LABEL_PX, then shorter
 * words, the longest label first. A shortened label keeps its full words as
 * its title.
 */
import { useLayoutEffect, useRef, useState } from 'react';
import { fitLabels } from './fitLabels';
import './OneLineLabels.css';

export interface OneLineLabel {
  text: string;
  className?: string;
}

export default function OneLineLabels({
  labels,
  className = '',
  ariaLabel,
  pill = false,
}: {
  labels: readonly OneLineLabel[];
  className?: string;
  ariaLabel?: string;
  pill?: boolean;
}) {
  const row = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState<{ texts: string[]; px: number } | null>(null);
  const key = labels.map((label) => label.text).join('|');

  useLayoutEffect(() => {
    const el = row.current;
    if (!el) return;
    const measure = () => {
      const style = getComputedStyle(el);
      const width =
        el.clientWidth -
        parseFloat(style.paddingLeft || '0') -
        parseFloat(style.paddingRight || '0');
      if (!(width > 0)) return;
      const pen = document.createElement('canvas').getContext('2d');
      if (!pen) return;
      const word = getComputedStyle(el.firstElementChild ?? el);
      pen.font = `${word.fontWeight} 100px ${word.fontFamily}`;
      const maxPx = parseFloat(style.getPropertyValue('--label-max')) || 18;
      const next = fitLabels(
        key.split('|'),
        width,
        (text) => pen.measureText(text.toUpperCase()).width / 100,
        { maxPx, padEm: pill ? 0.2 : 0.1, edgePx: pill ? 2 : 0 }
      );
      setFit((now) =>
        now && now.px === next.px && now.texts.join('|') === next.texts.join('|') ? now : next
      );
    };
    measure();
    // The app's condensed font can arrive after the first drawing.
    let live = true;
    void document.fonts?.ready.then(() => live && measure());
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(el);
    return () => {
      live = false;
      observer?.disconnect();
    };
  }, [key, pill]);

  return (
    <div
      ref={row}
      className={`one-line-labels${pill ? ' one-line-labels--pill' : ''} ${className}`}
      role="group"
      aria-label={ariaLabel}
      style={fit ? { fontSize: `${fit.px}px` } : undefined}
    >
      {labels.map(({ text, className: look = '' }, index) => {
        const shown = fit?.texts[index] ?? text;
        const Tag = shown === text ? 'span' : 'abbr';
        return (
          <Tag
            key={text}
            className={`one-line-label ${look}`}
            title={shown === text ? undefined : text}
          >
            {shown}
          </Tag>
        );
      })}
    </div>
  );
}
