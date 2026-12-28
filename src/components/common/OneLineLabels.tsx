/**
 * TOURNAMENT RULE LABELS ON ONE LINE, ALWAYS.
 * Dan, 2026-12-28, on the picture of the row: "YES THATS HOW IT SHOULD BE, ONE
 * LINE, NEVER STACKED". The row never wraps, scrolls or cuts a label off. It
 * gives way in this order: smaller type down to MIN_LABEL_PX, then shorter
 * words, the longest label first. A shortened label keeps its full words as
 * its title.
 */
import { useLayoutEffect, useRef, useState } from 'react';
import './OneLineLabels.css';

export const MIN_LABEL_PX = 11;
const GAP_EM = 0.25;

/** Shorter words for a label, longest first. A label not listed stays whole. */
const SHORTER: Readonly<Record<string, readonly string[]>> = {
  Rebuy: ['RB'],
  'Re-Entry': ['RE'],
  Freezeout: ['Freeze', 'FZ'],
  'Add-On': ['AO'],
  'Mystery Bounty': ['Mystery', 'MB'],
  Bounty: ['BTY'],
  'Multi-Day': ['MD'],
  XMTT: ['XM'],
  'VIP Only': ['VIP'],
  'All-In Or Fold': ['AOF'],
  'All In Or Fold': ['AOF'],
  'BB Ante': ['BBA'],
  Accelerated: ['Accel', 'ACC'],
  'Bubble Protection': ['Bubble', 'BP'],
  'Final Table Deal': ['FT Deal', 'FTD'],
  'No Chat': ['NC'],
  'You Are In': ['In'],
  'Hyper Turbo': ['Hyper'],
};

export function shorterForms(label: string): string[] {
  if (label.startsWith('Early Bird ')) return [label, label.replace('Early Bird', 'EB'), 'EB'];
  if (/^Bounty \S/.test(label)) return [label, 'Bounty', 'BTY'];
  return [label, ...(SHORTER[label] ?? [])];
}

/**
 * The words and type size that fit `width`. `em` is the width of a text at a
 * 1px font; `padEm` and `edgePx` are what each label adds around its words.
 */
export function fitLabels(
  labels: readonly string[],
  width: number,
  em: (text: string) => number,
  { maxPx, padEm, edgePx }: { maxPx: number; padEm: number; edgePx: number }
): { texts: string[]; px: number } {
  const forms = labels.map(shorterForms);
  const at = labels.map(() => 0);
  const size = () => {
    const units = forms.reduce((sum, f, i) => sum + em(f[at[i]]) + padEm, 0);
    const room = width - 1 - labels.length * edgePx;
    return room / (units + GAP_EM * (labels.length - 1));
  };
  for (;;) {
    const px = size();
    if (px >= MIN_LABEL_PX) break;
    let widest = -1;
    forms.forEach((f, i) => {
      if (at[i] === f.length - 1) return;
      if (widest < 0 || em(f[at[i]]) > em(forms[widest][at[widest]])) widest = i;
    });
    // Nothing left to shorten: smaller type is still better than a second line.
    if (widest < 0) break;
    at[widest] += 1;
  }
  return {
    texts: forms.map((f, i) => f[at[i]]),
    px: Math.floor(Math.min(maxPx, size()) * 100) / 100,
  };
}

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
