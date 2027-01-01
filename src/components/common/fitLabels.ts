/** Which words and type size keep a row of rule labels on one line (OneLineLabels.tsx). */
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
