import { useLayoutEffect, useRef } from 'react';

export function useNoticeBar(pinned: boolean, hasBar: boolean) {
  // The in-flow strip and its pinned copy can both be mounted. Only the
  // visible wrapper owns the height, including its responsive safe-area padding.
  const noticeBar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const bar = noticeBar.current;
    if (!bar) return;
    const style = document.body.style;
    const measure = () => {
      style.setProperty(
        '--ca-notice-bar-height',
        Math.ceil(bar.getBoundingClientRect().height) + 'px'
      );
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(bar);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
      style.removeProperty('--ca-notice-bar-height');
    };
  }, [pinned, hasBar]);

  return noticeBar;
}
