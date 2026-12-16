import { useEffect, useRef } from 'react';
import { getAnimationSpeed, prefersReducedMotion } from '../../utils/animationSpeed';
import type { BombFinish } from '../../lib/bombFinish';

/** Only the wick needs redrawing. The transparent shell remains a decoded image. */
export function BombWick({ finish, burning }: { finish: BombFinish; burning: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const g = canvas.current?.getContext('2d');
    if (!g) return;
    const start = performance.now();
    const reduced = prefersReducedMotion();
    const duration = 1700 * getAnimationSpeed();
    const gold = finish !== 'satin' && finish !== 'onyx';
    const wick = (u: number): [number, number] => [
      126 * u - 26 * Math.sin(u * 4),
      -161 - 61 * Math.sin(u * 2.9) - 19 * u,
    ];
    const chrome = g.createLinearGradient(-38, 0, 38, 0);
    (gold
      ? ['#492712', '#d8a25d', '#fff2c3', '#97602a', '#432410', '#daaa67', '#fff4cf']
      : ['#162235', '#97aac0', '#f2f9ff', '#6f8099', '#223149', '#a7b9ca', '#e6f3ff']
    ).forEach((color, i) => chrome.addColorStop(i / 6, color));
    let frame = 0;
    function paint(now: number) {
      if (!g) return;
      const elapsed = now - start;
      const remaining = burning ? 1 - Math.min(1, elapsed / duration) : 1;
      g.clearRect(0, 0, 960, 440);
      g.save();
      g.scale(2, 2);
      g.translate(224, 339);
      const line = (x: number, y: number, X: number, Y: number, color: string, width: number) => {
        g.strokeStyle = color;
        g.lineWidth = width;
        g.beginPath();
        g.moveTo(x, y);
        g.lineTo(X, Y);
        g.stroke();
      };
      g.lineCap = 'round';
      for (let j = 0; j < 3; j++)
        for (let i = 0; i < remaining * 100; i++) {
          const u = i / 100;
          line(
            ...wick(u),
            ...wick(u + 0.012),
            j === 0 ? '#211514' : j === 1 ? '#845737' : i % 4 < 2 ? '#eabf80' : '#60422c',
            [12, 9, 5][j]
          );
        }
      for (const [i, b] of [29, 34, 31, 38, 41].entries()) {
        g.fillStyle = chrome;
        g.beginPath();
        g.roundRect(-b, -166 + i * 9, b * 2, 8, 3);
        g.fill();
      }
      const [x, y] = wick(remaining);
      g.globalCompositeOperation = 'lighter';
      const glow = g.createRadialGradient(x, y, 0, x, y, 62);
      glow.addColorStop(0, '#fff');
      glow.addColorStop(0.12, '#ffb73b');
      glow.addColorStop(0.34, '#ff6d004d');
      glow.addColorStop(1, '#ff600000');
      g.fillStyle = glow;
      g.fillRect(x - 62, y - 62, 124, 124);
      for (let i = 0; i < 48; i++) {
        const a = i * 2.4,
          u = (i * 0.618 + elapsed * (0.002 + 0.0004 * (i % 6))) % 1,
          r = u * (24 + (i % 9) * 6);
        g.globalAlpha = 1 - u;
        line(
          x + r * Math.cos(a),
          y + r * Math.sin(a) + u * u * 25,
          x + 1.14 * r * Math.cos(a),
          y + 1.14 * r * Math.sin(a) + u * u * 25,
          i % 3 ? '#ff8835' : '#fff1ad',
          1.5
        );
      }
      g.restore();
      if (!reduced && remaining > 0) frame = requestAnimationFrame(paint);
    }
    paint(start);
    return () => cancelAnimationFrame(frame);
  }, [burning, finish]);
  return <canvas className="bpo-wick" width={960} height={440} ref={canvas} aria-hidden="true" />;
}
