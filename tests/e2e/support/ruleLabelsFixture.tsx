/** The real rule label row, for the browser cases in css/tournamentLobbyTabPanelHeightCases.ts. */
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import OneLineLabels from '../../../src/components/common/OneLineLabels';

let root: Root | undefined;
declare global {
  interface Window {
    showRuleLabels(labels: string[], pill: boolean): void;
  }
}
window.showRuleLabels = (labels, pill) => {
  root ??= createRoot(document.getElementById('labels')!);
  flushSync(() =>
    root!.render(
      <OneLineLabels
        pill={pill}
        className={pill ? 'dov-tags' : 'lobby-card-tags'}
        ariaLabel="Tournament Rules"
        labels={labels.map((text) => ({ text, className: pill ? 'tl-badge' : 'sc-label' }))}
      />
    )
  );
};
