import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { fitNameToLine } from '../../lib/fitNameToLine';

/** The name line of a player card: one line, shrunk to the room it has. */
export function PlayerNameLine({ children }: { children: ReactNode }) {
  const line = useRef<HTMLSpanElement>(null);
  // Every render: the name, its Online mark or its search highlight may differ.
  useLayoutEffect(() => {
    if (line.current) fitNameToLine(line.current);
  });
  useLayoutEffect(() => {
    const element = line.current;
    if (!element) return;
    let width = element.clientWidth;
    const fit = () => fitNameToLine(element);
    // The type size changes the line's height, never its width: refit only
    // when the room changed, so the observer cannot feed itself.
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            if (element.clientWidth === width) return;
            width = element.clientWidth;
            fit();
          });
    observer?.observe(element);
    // The display face arrives after first paint and is wider than its stand-in.
    let live = true;
    void document.fonts?.ready.then(() => {
      if (live) fit();
    });
    return () => {
      live = false;
      observer?.disconnect();
    };
  }, []);
  return (
    <span className="player-name-line" ref={line}>
      {children}
    </span>
  );
}
