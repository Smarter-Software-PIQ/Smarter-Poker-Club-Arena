import React, { useEffect, useState } from 'react';
import Effects from './MysteryChestEffects';
import s from './MysteryChestStage.module.css';
import { soundService } from '../../services/SoundService';
import './Bounty.css';
const art = import.meta.env.BASE_URL + 'arena-motion/cobalt-';
const chestScene = () => art + 'scene-v1.webp';
const chestArtwork = () => art + 'motion-v1.webp';
function Medal({ amount, unit }) {
  const n = amount.toLocaleString('en-US', { maximumFractionDigits: 2 }),
    size = Math.min(170, (570 / n.length) * 1.6);
  return (
    <svg
      className="arena-mystery-metal"
      viewBox="0 0 800 210"
      role="img"
      aria-label={n + ' ' + unit}
    >
      <defs>
        {[
          '#fffffa #ffeeba #fbc468 #b06513 #ffda78 #fff7be #ffbb46',
          '#fff #fff #c5d7f4 #8895b1 #fff #e4eeff #d1e3fe',
        ].map((r, i) => (
          <linearGradient key={i} id={'arena-g' + i} x2=".09" y2="1">
            {r.split(' ').map((color, j) => (
              <stop key={j} offset={[0, 0.22, 0.42, 0.57, 0.71, 0.85, 1][j]} stopColor={color} />
            ))}
          </linearGradient>
        ))}
        <linearGradient id="arena-shine">
          <stop stopColor="white" stopOpacity="0" />
          <stop offset=".5" stopColor="white" />
          <stop offset="1" stopColor="white" stopOpacity="0" />
        </linearGradient>
        <g
          id="arena-type"
          fontWeight="900"
          fontFamily="Inter, sans-serif"
          textAnchor="middle"
          transform="translate(400 0) skewX(-10)"
        >
          <text x="25" y="136" fontSize={size}>
            {n}
          </text>
          <text y="198" x="38" fontSize="35" letterSpacing="10">
            {unit}
          </text>
        </g>
        <mask id="arena-cut">
          <use href="#arena-type" fill="white" />
        </mask>
      </defs>
      <g strokeLinejoin="round" paintOrder="stroke fill">
        {[
          '#020614',
          '#80501b',
          '#321800',
          '#57300f',
          '#815018',
          '#be8136',
          '#663716',
          '#ffdd8f',
          '#fff8d6',
        ].map((c, i) => (
          <use
            key={i}
            href="#arena-type"
            stroke={c}
            fill={c}
            strokeWidth={i ? 6 : 9}
            y={10 - 1.4 * i}
          />
        ))}
        <use href="#arena-type" fill="url(#arena-g0)" stroke="#94571f" strokeWidth="2" />
        <use href="#arena-type" fill="url(#arena-g0)" stroke="#fff9d3" strokeWidth="1" y="-1" />
        <text
          y="197"
          x="38"
          fontSize="35"
          letterSpacing="10"
          fontWeight="900"
          fontFamily="Inter, sans-serif"
          textAnchor="middle"
          transform="translate(400 0) skewX(-10)"
          fill="url(#arena-g1)"
          stroke="#eef7ff"
          strokeWidth="1"
        >
          {unit}
        </text>
      </g>
      <g mask="url(#arena-cut)">
        <path className="arena-mystery-shine" fill="url(#arena-shine)" d="M0 0h150L65 210H-85Z" />
      </g>
    </svg>
  );
}
function Scene({ theme, playing, award }) {
  const [opened, open] = useState(!playing);
  useEffect(() => {
    if (playing) {
      const timer = setTimeout(() => open(true), 1000);
      return () => clearTimeout(timer);
    }
  }, []);
  const scene = { backgroundImage: 'url(' + chestScene(theme) + ')' };
  return (
    <div className={s.scene + ' ' + (playing ? 'arena-mystery-roll' : 'arena-mystery-still')}>
      <div className={s.stars} />
      <div className={s.dust}>
        {Array.from({ length: 56 }, (_, i) => (
          <i
            key={i}
            style={{
              left: ((i * 73) % 101) + '%',
              top: ((i * 61) % 97) + '%',
              animationDelay: -((i * 17) % 31) / 4 + 's',
            }}
          />
        ))}
      </div>
      <Effects className={s.fx} selected={playing && opened ? 1 : null} />
      <div className={s.board + ' arena-mystery-board'}>
        <div className={s.mast}>
          <div className={s.title} style={scene}>
            Mystery Bounty
          </div>
        </div>
        <div className="arena-mystery-name">
          <b>{award.player}</b> Just Pulled {award.rank === 1 ? 'The' : 'A'} Top Bounty!
        </div>
        <div className={s.choices + ' arena-mystery-row'}>
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className={s.pick + ' arena-mystery-chest'}
              data-outcome={!opened ? 'closed' : i === 1 ? 'won' : 'other'}
              style={{
                '--phase': -0.15 - i * 1.17 + 's',
                '--drop': i * 130 + 'ms',
                '--open': [1840, 700, 2320][i] + 'ms',
              }}
            >
              <span className={s.platform + ' arena-mystery-base'} style={scene}>
                <span className={s.shadow} />
              </span>
              <span className={s.object} data-chest-art="">
                <span className={s.aura} />
                <span className={s.hover}>
                  <span className={s.lift}>
                    {opened && <span className={s.rays} />}
                    <span
                      className={s.art}
                      style={{ backgroundImage: 'url(' + chestArtwork(theme) + ')' }}
                    />
                    {opened ? <span className={s.flash} /> : <span className={s.glint} />}
                  </span>
                </span>
              </span>
            </div>
          ))}
        </div>
        <div className="arena-mystery-award">
          <Medal amount={award.amount} unit={award.unit} />
        </div>
      </div>
    </div>
  );
}

export function Award({ award }) {
  useEffect(() => {
    const arrive = soundService.playCommanderCue?.('arrive');
    const reveal = soundService.playCommanderCue?.('reveal', 1);
    return () => {
      arrive?.();
      reveal?.();
    };
  }, []);
  return (
    <div className="arena-bounty-award" aria-hidden="true">
      <section className={s.stage} data-theme="cobalt" data-decorated="true">
        <Scene playing theme="cobalt" award={award} />
      </section>
    </div>
  );
}
export function Board({ children, player, selected, status, enabled }) {
  if (!enabled) return children;
  const scene = { backgroundImage: 'url(' + chestScene() + ')' };
  return (
    <div className="arena-bounty-board">
      <section className={s.stage} data-theme="cobalt" data-decorated="true">
        <div className={s.scene}>
          <div className={s.stars} />
          <div className={s.dust}>
            {Array.from({ length: 56 }, (_, i) => (
              <i
                key={i}
                style={{
                  left: ((i * 73) % 101) + '%',
                  top: ((i * 61) % 97) + '%',
                  animationDelay: -((i * 17) % 31) / 4 + 's',
                }}
              />
            ))}
          </div>
          <Effects className={s.fx} selected={selected} />
          <div className={s.board}>
            <div className={s.mast}>
              <div className={s.title} style={scene}>
                Mystery Bounty
              </div>
            </div>
            <div className={s.status}>
              <b>{player}</b> {status}
            </div>
            <div className={s.choices}>{children}</div>
          </div>
        </div>
      </section>
    </div>
  );
}
export const pickClass = s.pick;
export function Artwork({ open }) {
  const scene = { backgroundImage: 'url(' + chestScene() + ')' };
  return (
    <span aria-hidden="true">
      <span className={s.platform} style={scene}>
        <span className={s.shadow} />
      </span>
      <span className={s.object}>
        <span className={s.aura} />
        <span className={s.hover}>
          <span className={s.lift}>
            {open && <span className={s.rays} />}
            <span className={s.art} style={{ backgroundImage: 'url(' + chestArtwork() + ')' }} />
            {open ? <span className={s.flash} /> : <span className={s.glint} />}
          </span>
        </span>
      </span>
    </span>
  );
}
